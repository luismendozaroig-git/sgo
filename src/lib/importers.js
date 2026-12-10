import { supabase } from './supabase'
import { CATS } from '../views/cruds'

// Importadores de Excel. Cada uno recibe las filas (sin encabezado) y los datos actuales (ctx); devuelve un mensaje de resultado.
const txt = v => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim())
const norm = v => String(v ?? '').trim().toLowerCase()
const entero = v => (typeof v === 'number' ? Math.round(v) : Number(String(v ?? '').replace(/\D/g, ''))) || 0
const coord = v => { const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(',', '.')); return v === null || v === '' || v === undefined || Number.isNaN(n) ? null : n }
const pct = v => Math.min(100, Math.max(0, Number(String(v ?? '').replace(',', '.')) || 0))
const cat = v => CATS.find(c => norm(c) === norm(v)) || null
const hoy = () => new Date().toISOString().slice(0, 10)
const sinAcentos = s => norm(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[.,;:\s]+$/, '').replace(/\s+/g, ' ')
const unidad = u => sinAcentos(u).replace(/[²³.]/g, '')
const dec = v => (typeof v === 'number' ? v : Number(String(v ?? '').replace(',', '.')) || 0)
const guessCat = n => (/mano de obra|oficial|ayudante|peon|jornal|capataz|encargado/i.test(sinAcentos(n)) ? 'Mano de Obra'
  : /retroexcavadora|hormigonera|compactador|vibrador|alquiler|equipo|maquina|camion|andamio/i.test(sinAcentos(n)) ? 'Maquinarias' : 'Materiales')
const fecha = v => {
  if (!v) return null
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  const s = String(v).trim(), m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null
}
const need = rows => { if (!rows.length) throw new Error('No se encontraron filas válidas. Revisa que el archivo use la plantilla.'); return rows }
const fail = error => { if (error) throw new Error(error.message) }
const ins = async (table, data) => fail((await supabase.from(table).insert(data)).error)
const ups = async (table, data) => fail((await supabase.from(table).upsert([...new Map(data.map(d => [d.code, d])).values()], { onConflict: 'code' })).error)
// Crea los registros que faltan (por nombre) y devuelve {nombre → id}
const crearFaltantes = async (table, existentes, nombres, extra = () => ({})) => {
  const ids = Object.fromEntries(existentes.map(x => [norm(x.name), x.id]))
  const faltan = [...new Map(nombres.filter(n => n && !ids[norm(n)]).map(n => [norm(n), n])).values()]
  if (faltan.length) {
    const { data, error } = await supabase.from(table).insert(faltan.map(name => ({ name, ...extra(name) }))).select('id,name')
    fail(error); data.forEach(x => { ids[norm(x.name)] = x.id })
  }
  return { ids, creados: faltan.length }
}

export const IMPORTS = {
  clients: {
    label: 'Clientes', file: 'plantilla-clientes.xlsx', desc: 'Nombre, RUC, contacto, teléfono, correo y dirección. Los que ya existen (por nombre) se omiten.',
    run: async (rows, ctx) => {
      const todo = need(rows.filter(r => r[0])), vistos = new Set(ctx.clients.map(c => norm(c.name))), nuevos = []
      todo.forEach(r => { if (vistos.has(norm(r[0]))) return; vistos.add(norm(r[0])); nuevos.push({ name: txt(r[0]), ruc: txt(r[1]), contact: txt(r[2]), phone: txt(r[3]), email: txt(r[4]), address: txt(r[5]) }) })
      if (nuevos.length) await ins('sgo_clients', nuevos)
      return `${nuevos.length} cliente(s) nuevo(s)` + (todo.length > nuevos.length ? ` · ${todo.length - nuevos.length} omitido(s) por ya existir` : '')
    }
  },
  suppliers: {
    label: 'Proveedores', file: 'plantilla-proveedores.xlsx', desc: 'Razón social, RUC, categoría, contacto, teléfono, correo y estado. Los que ya existen (por nombre) se omiten.',
    run: async (rows, ctx) => {
      const todo = need(rows.filter(r => r[0])), vistos = new Set(ctx.suppliers.map(s => norm(s.name))), nuevos = []
      todo.forEach(r => { if (vistos.has(norm(r[0]))) return; vistos.add(norm(r[0])); nuevos.push({ name: txt(r[0]), ruc: txt(r[1]), category: cat(r[2]), contact: txt(r[3]), phone: txt(r[4]), email: txt(r[5]), status: norm(r[6]) === 'inactivo' ? 'Inactivo' : 'Activo' }) })
      if (nuevos.length) await ins('sgo_suppliers', nuevos)
      return `${nuevos.length} proveedor(es) nuevo(s)` + (todo.length > nuevos.length ? ` · ${todo.length - nuevos.length} omitido(s) por ya existir` : '')
    }
  },
  insumos: {
    label: 'Insumos', file: 'plantilla-insumos.xlsx', desc: 'Código, descripción, categoría, unidad, precio y proveedor. Si el código ya existe, se actualiza el precio. Si el proveedor no existe, se crea.',
    run: async (rows, ctx) => {
      const todo = need(rows.filter(r => r[1]))
      const { ids, creados } = await crearFaltantes('sgo_suppliers', ctx.suppliers, todo.map(r => txt(r[5])), () => ({}))
      const filas = todo.map(r => ({ code: txt(r[0]), name: txt(r[1]), category: cat(r[2]), unit: txt(r[3]), price_pyg: entero(r[4]), supplier_id: r[5] ? ids[norm(r[5])] : null, price_updated: hoy() }))
      const con = filas.filter(f => f.code), sin = filas.filter(f => !f.code), existentes = new Set(ctx.insumos.map(i => i.code))
      if (con.length) await ups('sgo_insumos', con)
      if (sin.length) await ins('sgo_insumos', sin)
      const act = con.filter(f => existentes.has(f.code)).length
      return `${filas.length - act} insumo(s) nuevo(s) · ${act} actualizado(s)` + (creados ? ` · ${creados} proveedor(es) creado(s)` : '')
    }
  },
  apu: {
    label: 'Análisis APU', file: 'plantilla-apu.xlsx',
    desc: 'Una fila por insumo de cada rubro. Los insumos se reconocen por código o por nombre; los que no existen se crean. Verás una vista previa antes de guardar.',
    prepare: async (rows, ctx) => {
      const todo = need(rows.filter(r => r[1] || r[5]))
      const porCod = Object.fromEntries(ctx.insumos.filter(i => i.code).map(i => [norm(i.code), i]))
      const porNom = {}; ctx.insumos.forEach(i => { (porNom[sinAcentos(i.name)] ||= []).push(i) })
      const maxN = {}, pre = { Materiales: 'MAT', 'Mano de Obra': 'MO', Maquinarias: 'MQ' }
      ctx.insumos.forEach(i => { const m = String(i.code || '').match(/^([A-Za-z]+)-(\d+)$/); if (m) maxN[m[1].toUpperCase()] = Math.max(maxN[m[1].toUpperCase()] || 0, +m[2]) })
      const codInsumo = c => { const p = pre[c]; maxN[p] = (maxN[p] || 0) + 1; return p + '-' + String(maxN[p]).padStart(2, '0') }
      let nApu = Math.max(0, ...ctx.apus.map(a => +(String(a.code || '').match(/^APU-(\d+)$/i)?.[1] || 0)))
      const rubros = {}, nuevos = {}, avisos = []
      let vinculados = 0
      todo.forEach(([code, desc, unit, ind, util, nombre, uins, rend, precio, icode, totalRev]) => {
        if (!desc) return
        const k = txt(code) || sinAcentos(desc)
        const R = rubros[k] ||= { code: txt(code) || 'APU-' + String(++nApu).padStart(2, '0'), description: txt(desc), unit: txt(unit), ind: dec(ind), util: dec(util), items: [], calc: 0, total: 0 }
        if (totalRev) R.total = entero(totalRev)
        if (!nombre && !icode) return
        let match = icode ? porCod[norm(icode)] : null
        if (icode && !match) avisos.push(`Código de insumo "${icode}" no existe (rubro ${R.description}). Se intenta reconocer "${nombre || ''}" por nombre.`)
        if (!match && nombre) {
          const cands = porNom[sinAcentos(nombre)] || []
          match = cands.find(i => unidad(i.unit) === unidad(uins))
          if (!match && cands.length) avisos.push(`"${nombre}": en el catálogo está en ${cands[0].unit} y el Excel dice ${uins || '—'}. Se crea uno nuevo en ${uins || '—'}; si es el mismo insumo, indica su código en la columna J.`)
        }
        if (!match && !nombre) return
        const y = dec(rend), item = { yield: y }
        if (match) { item.id = match.id; vinculados++ } else {
          const key = sinAcentos(nombre) + '|' + unidad(uins), c = guessCat(nombre)
          nuevos[key] ||= { code: codInsumo(c), name: txt(nombre), category: c, unit: txt(uins), price_pyg: entero(precio), price_updated: hoy() }
          item.nuevo = key
        }
        R.items.push(item)
        R.calc += y * (precio ? entero(precio) : Number(match?.price_pyg) || 0)
      })
      const lista = Object.values(rubros); let verificados = 0
      lista.forEach(R => {
        if (!R.total) return
        if (Math.abs(R.calc - R.total) > 1) avisos.push(`Rubro "${R.description}": la suma de cantidad × precio da ₲ ${Math.round(R.calc).toLocaleString('es-PY')} y el total indicado es ₲ ${R.total.toLocaleString('es-PY')}. Revisa cantidades o precios.`)
        else verificados++
      })
      const existentes = new Set(ctx.apus.map(a => a.code))
      const reemplazo = lista.filter(R => existentes.has(R.code)).length
      const resumen = [`${lista.length} rubro(s)` + (reemplazo ? ` (${reemplazo} ya existe(n) y se reemplazará su composición)` : ''),
        `${vinculados} insumo(s) reconocido(s) en tu catálogo`, `${Object.keys(nuevos).length} insumo(s) nuevo(s) que se crearán con el precio del Excel`]
      if (verificados) resumen.push(`${verificados} rubro(s) con el total verificado ✔`)
      const commit = async () => {
        const creados = {}, nl = Object.values(nuevos)
        if (nl.length) { const { data, error } = await supabase.from('sgo_insumos').insert(nl).select('id,code'); fail(error); data.forEach(d => { creados[d.code] = d.id }) }
        await ups('sgo_apu', lista.map(R => ({ code: R.code, description: R.description, unit: R.unit, indirects_pct: R.ind, profit_pct: R.util,
          items: R.items.map(it => ({ insumo_id: it.id || creados[nuevos[it.nuevo].code], yield: it.yield })) })))
        return `${lista.length} rubro(s) importado(s) · ${nl.length} insumo(s) creado(s)`
      }
      return { resumen, avisos: avisos.slice(0, 30), commit }
    }
  },
  obras: {
    label: 'Obras', file: 'plantilla-obras.xlsx', desc: 'Código, nombre, cliente, dirección, coordenadas, presupuesto, estado, supervisor, fechas y avances. Si el código existe, la obra se actualiza. Si el cliente no existe, se crea.',
    run: async (rows, ctx) => {
      const todo = need(rows.filter(r => r[1]))
      const { ids, creados } = await crearFaltantes('sgo_clients', ctx.clients, todo.map(r => txt(r[2])))
      const usados = new Set(ctx.obras.map(o => o.code)), anio = new Date().getFullYear()
      let n = ctx.obras.length, nuevas = 0
      const lista = todo.map(r => {
        let code = txt(r[0]) || ''
        while (!code) { n++; const c = 'OB-' + anio + '-' + String(n).padStart(2, '0'); if (!usados.has(c)) code = c }
        if (!usados.has(code)) nuevas++
        usados.add(code)
        const status = ['En Proceso', 'Finalizada', 'Pausada'].find(s => norm(s) === norm(r[7])) || 'En Proceso'
        const budget = entero(r[6]), real = pct(r[12])
        return { code, name: txt(r[1]), client_id: r[2] ? ids[norm(r[2])] : null, address: txt(r[3]), lat: coord(r[4]), lng: coord(r[5]), budget_pyg: budget, status,
          supervisor: txt(r[8]), start_date: fecha(r[9]), end_date: fecha(r[10]), planned_progress: pct(r[11]), real_progress: real, executed_pyg: Math.round(budget * real / 100) }
      })
      await ups('sgo_obras', lista)
      return `${nuevas} obra(s) nueva(s) · ${lista.length - nuevas} actualizada(s)` + (creados ? ` · ${creados} cliente(s) creado(s)` : '')
    }
  }
}
