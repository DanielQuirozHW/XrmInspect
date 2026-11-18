// XrmInspect — form-info.js
// Form Info card, Entity Metadata panel, Form Feature section builder

// Xrm.Page is deprecated and, during a SPA transition between two entity
// forms, can keep resolving to the *previous* form for a short while — it
// doesn't error, it just returns stale data. So we snapshot the nav key we
// were called for and re-check it before AND after the page-context round
// trip (a newer navigation supersedes us), and we cross-check the returned
// entityName against the URL's etn, retrying a few times if Xrm.Page hasn't
// caught up yet.
function tryAutoLoadFormInfo(delay) {
  state.formInfoError = null;
  state.formInfoRequested = true;
  const navKeyAtCall = state.navKey;
  const expectedEtn = new URLSearchParams(window.location.search).get('etn');

  async function attempt(remainingRetries, wait) {
    await new Promise(resolve => setTimeout(resolve, wait));
    if (state.navKey !== navKeyAtCall) return;

    const r = await runInPageContext(getFormInfo, []);
    if (state.navKey !== navKeyAtCall) return;

    if (!r.error && expectedEtn && r.entityName && r.entityName !== expectedEtn && remainingRetries > 0) {
      return attempt(remainingRetries - 1, 400);
    }

    if (!r.error) { state.formInfo = r; state.formInfoError = null; }
    else { state.formInfoError = r.error; }
    renderSidebar();
  }

  attempt(3, delay || 300);
}

function buildFormInfoCard() {
  const info = state.formInfo;

  if (!info) {
    if (state.formInfoError) {
      const box = h('div', { class: 'error-box', style: 'margin-bottom:8px;' }, '⚠ ' + state.formInfoError + ' ');
      const retryBtn = h('button', { class: 'form-info-btn', style: 'margin-left:4px;' }, '↻ Reintentar');
      retryBtn.addEventListener('click', () => {
        state.formInfoError = null;
        renderSidebar();
        tryAutoLoadFormInfo(0);
      });
      box.appendChild(retryBtn);
      return box;
    }
    // No auto-load on navigation or sidebar-open anymore — the user has to
    // explicitly ask for it, same warn-box + Cargar pattern as
    // buildFormInfoRequiredNote() elsewhere in the sidebar.
    if (!state.formInfoRequested) {
      const row = h('div', { class: 'warn-box', style: 'margin-bottom:8px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;' },
        '⚠ Info del Formulario no cargada'
      );
      const loadBtn = h('button', { class: 'btn-primary', style: 'padding:3px 10px;font-size:11px;flex-shrink:0;' }, 'Cargar');
      loadBtn.addEventListener('click', () => {
        // tryAutoLoadFormInfo sets formInfoRequested=true synchronously (before
        // its first await) — call it before renderSidebar() so this same render
        // picks up the spinner branch below instead of flashing this button again.
        tryAutoLoadFormInfo(0);
        renderSidebar();
      });
      row.appendChild(loadBtn);
      return row;
    }
    return h('div', { style: 'padding:4px 0 8px;' }, spinner('Cargando info del formulario…'));
  }

  const api = window.XrmInspectAPI;
  const orgUrl = api ? api.getOrgUrl() : window.location.origin;

  const card = h('div', { class: 'form-info-card' });

  // ── Header: entity name + open record ──────────────────────────────────
  // Built from entityName/recordId rather than window.location.href — during
  // SPA navigation Dynamics can update Xrm.Page before the address bar
  // catches up (see comment atop tryAutoLoadFormInfo), so the visible URL can
  // still point at a different record; opening it verbatim in a new tab was
  // landing on a blank/new record — indistinguishable from hitting "Duplicar".
  const openRecordBtn = h('button', { class: 'form-info-entity-link' }, '↗');
  openRecordBtn.title = 'Abrir registro en nueva pestaña';
  openRecordBtn.addEventListener('click', () => {
    const url = info.recordId
      ? `${orgUrl}/main.aspx?pagetype=entityrecord&etn=${info.entityName}&id=${info.recordId}`
      : window.location.href;
    window.open(url, '_blank');
  });
  card.appendChild(h('div', { class: 'form-info-entity-row' },
    h('span', { class: 'form-info-entity-name' }, info.entityName || '—'),
    openRecordBtn
  ));
  card.appendChild(h('div', { class: 'form-info-form-label' }, info.formName || '—'));
  card.appendChild(h('hr', { class: 'form-info-divider' }));

  // ── Data rows ──────────────────────────────────────────────────────────
  const rows = h('div', { class: 'form-info-rows' });
  function infoRow(label, value) {
    if (!value) return null;
    const shortVal = value.length > 28 ? value.substring(0, 28) + '…' : value;
    const cb = h('button', { class: 'form-info-btn' }, 'Copiar');
    cb.addEventListener('click', () => copyText(value, cb));
    return h('div', { class: 'form-info-row' },
      h('span', { class: 'form-info-row-label' }, label),
      h('span', { class: 'form-info-row-value', title: value }, shortVal),
      cb
    );
  }
  [['Registro', info.recordId], ['Formulario', info.formName], ['Form ID', info.formId]]
    .forEach(([lbl, val]) => { const r = infoRow(lbl, val); if (r) rows.appendChild(r); });
  card.appendChild(rows);
  card.appendChild(h('hr', { class: 'form-info-divider' }));

  // ── Copy actions ────────────────────────────────────────────────────────
  const copyActions = h('div', { class: 'form-info-actions' });
  function qCopy(label, getValue) {
    const btn = h('button', { class: 'form-info-btn' }, label);
    btn.addEventListener('click', () => { const v = getValue(); if (v) copyText(v, btn); });
    return btn;
  }
  copyActions.appendChild(qCopy('Copiar Entidad', () => info.entityName));
  copyActions.appendChild(qCopy('Copiar URL',     () => window.location.href));
  card.appendChild(copyActions);

  // ── Tool actions ────────────────────────────────────────────────────────
  const toolActions = h('div', { class: 'form-info-actions', style: 'border-top:1px solid #252a3d;' });

  if (info.formId && api) {
    // Copiar XML
    const cpXmlBtn = h('button', { class: 'form-info-btn' }, '📋 Copiar XML');
    cpXmlBtn.addEventListener('click', async () => {
      cpXmlBtn.disabled = true; cpXmlBtn.textContent = '⏳';
      try {
        const data = await api.getSystemFormXml(info.formId);
        if (data && data.formxml) {
          await navigator.clipboard.writeText(data.formxml);
          cpXmlBtn.textContent = '✓ Copiado';
        } else { cpXmlBtn.textContent = '⚠ Sin XML'; }
      } catch (_) { cpXmlBtn.textContent = '⚠ Error'; }
      setTimeout(() => { cpXmlBtn.disabled = false; cpXmlBtn.textContent = '📋 Copiar XML'; }, 2000);
    });
    toolActions.appendChild(cpXmlBtn);

    // Descargar XML
    const dlXmlBtn = h('button', { class: 'form-info-btn' }, '⬇ XML');
    dlXmlBtn.title = 'Descargar FormXML como archivo .xml';
    dlXmlBtn.addEventListener('click', async () => {
      dlXmlBtn.disabled = true; dlXmlBtn.textContent = '…';
      try {
        const data = await api.getSystemFormXml(info.formId);
        if (data && data.formxml) {
          const blob = new Blob([data.formxml], { type: 'application/xml' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = (info.formName || 'form').replace(/[^\w\s-]/g, '').trim() + '.xml';
          a.click();
          URL.revokeObjectURL(a.href);
        }
      } catch (_) {}
      dlXmlBtn.disabled = false; dlXmlBtn.textContent = '⬇ XML';
    });
    toolActions.appendChild(dlXmlBtn);

    // Resumen del Formulario (campos + vistas/subgrids + eventos JS + web resources)
    const summaryBtn = h('button', { class: 'form-info-btn' }, '🧾 Resumen');
    summaryBtn.title = 'Campos, vistas de subgrids, eventos JS y web resources del formulario';
    summaryBtn.addEventListener('click', async () => {
      if (state.formSummaryResult && state.formSummaryResult.loading) return;
      if (state.formSummaryResult) { state.formSummaryResult = null; renderSidebar(); return; }
      closeSiblingPanels('formInfoTools', 'formSummaryResult');
      state.formSummaryResult = { loading: true, entityName: info.entityName, formName: info.formName };
      renderSidebar();
      try {
        state.formSummaryResult = await loadFormSummary(info, api);
      } catch (e) {
        state.formSummaryResult = { entityName: info.entityName, formName: info.formName, error: e.message };
      }
      renderSidebar();
    });
    toolActions.appendChild(summaryBtn);
  }

  if (info.entityName && api) {
    const metaBtn = h('button', { class: 'form-info-btn' }, '📊 Metadata');
    metaBtn.addEventListener('click', async () => {
      if (state.entityMetadataResult && state.entityMetadataResult.loading) return;
      if (state.entityMetadataResult) { state.entityMetadataResult = null; renderSidebar(); return; }
      closeSiblingPanels('formInfoTools', 'entityMetadataResult');
      state.entityMetadataResult = { loading: true, entityName: info.entityName };
      renderSidebar();
      try {
        const [attrsData, optData, picklistData, formsData] = await Promise.all([
          api.getEntityAttributes(info.entityName),
          api.getStateStatusOptions(info.entityName),
          api.getPicklistOptions(info.entityName),
          api.rawGet(`/api/data/v9.2/systemforms?$filter=objecttypecode eq '${info.entityName}' and type eq 2&$select=name,type,ismanaged,modifiedon,createdon&$top=200`).catch(() => null),
        ]);
        state.entityMetadataResult = {
          entityName: info.entityName,
          attributes: attrsData.value || [],
          stateOptions: optData.stateOptions || [],
          statusOptions: optData.statusOptions || [],
          picklistOptions: picklistData || {},
          forms: (formsData && formsData.value || []).filter(f => f.type !== 0),
        };
      } catch (e) { state.entityMetadataResult = { entityName: info.entityName, error: e.message }; }
      renderSidebar();
    });
    toolActions.appendChild(metaBtn);
  }

  if (info.formId && api) {
    // main.aspx has no documented "formeditor" pagetype (only entityrecord and
    // entitylist are supported) and the classic /tools/formEditor/ page was
    // retired along with the rest of the legacy web client — both 404/error
    // on modern UCI-only orgs. The maker portal's form editor is the only
    // remaining route, and it's solution-scoped, hence the extra lookup.
    const editBtn = h('button', { class: 'form-info-btn' }, '✏️ Editar');
    editBtn.addEventListener('click', async () => {
      editBtn.disabled = true; editBtn.textContent = '…';
      try {
        const [envId, solutionId] = await Promise.all([
          api.getEnvironmentId(),
          api.getDefaultSolutionId(),
        ]);
        if (!envId || !solutionId) throw new Error('Sin EnvironmentId/SolutionId');
        window.open(`https://make.powerapps.com/e/${envId}/s/${solutionId}/entity/${info.entityName}/form/edit/${info.formId}`, '_blank');
      } catch (_) { editBtn.textContent = '⚠'; }
      setTimeout(() => { editBtn.textContent = '✏️ Editar'; editBtn.disabled = false; }, 1500);
    });
    toolActions.appendChild(editBtn);
  }

  // Classic web client pages (tools/systemcustomization/...) were retired by
  // Microsoft, so we resolve the Power Platform Environment ID and deep-link
  // into the maker portal instead. The maker portal's /entities/{id} route
  // takes the table's MetadataId GUID, not its logical name — passing the
  // logical name resolves to a "Desconocido" (unknown) table page.
  const openEntityBtn = h('button', { class: 'form-info-btn' }, '🗂 Entidad');
  openEntityBtn.addEventListener('click', async () => {
    if (!api) return;
    openEntityBtn.disabled = true; openEntityBtn.textContent = '…';
    try {
      const [envId, meta] = await Promise.all([
        api.getEnvironmentId(),
        api.getEntityMetadataId(info.entityName),
      ]);
      if (!envId || !meta || !meta.MetadataId) throw new Error('Sin EnvironmentId/MetadataId');
      window.open(`https://make.powerapps.com/environments/${envId}/entities/${meta.MetadataId}`, '_blank');
    } catch (_) { openEntityBtn.textContent = '⚠'; }
    setTimeout(() => { openEntityBtn.textContent = '🗂 Entidad'; openEntityBtn.disabled = false; }, 1500);
  });
  toolActions.appendChild(openEntityBtn);

  card.appendChild(toolActions);

  // ── Metadata panel ─────────────────────────────────────────────────────
  if (state.entityMetadataResult) card.appendChild(buildEntityMetadataPanel(state.entityMetadataResult));

  // ── Form summary panel ──────────────────────────────────────────────────
  if (state.formSummaryResult) card.appendChild(buildFormSummaryPanel(state.formSummaryResult));

  return card;
}

// ══════════════════════════════════════════════════════════════════════════════
// RESUMEN DEL FORMULARIO — campos (por tab/sección) + vistas usadas en subgrids
// ══════════════════════════════════════════════════════════════════════════════

// Classic Sub-Grid control, plus the newer PCF-based Grid (Data Set) control that
// UCI defaults to for subgrids created in more recent form-designer versions —
// both render as subgrids but ship different classids.
const SUBGRID_CLASSIDS = [
  '{E7A81278-8635-4D1E-926A-F8FF6A10A2B0}',
  '{9FDF5F91-88B1-47F4-AD53-C11EFC01A01D}',
];

// Parses FormXML into { tabs: [{name, visible, sections:[{name, fields:[{logicalName,label,locked}]}]}],
// subgrids: [{id, label, targetEntity, viewId, relationshipName}] }
function parseFormXmlSummary(formXml) {
  const doc = new DOMParser().parseFromString(formXml, 'application/xml');
  const tabs = [];
  const subgrids = [];
  const seenFields = new Set();

  doc.querySelectorAll('form > tabs > tab').forEach(tabEl => {
    const tabLabelEl = tabEl.querySelector(':scope > labels > label');
    const tabName = (tabLabelEl && tabLabelEl.getAttribute('description')) || tabEl.getAttribute('name') || '(sin nombre)';
    const tabVisible = tabEl.getAttribute('visible') !== 'false';
    const sections = [];

    tabEl.querySelectorAll('section').forEach(sectionEl => {
      const secLabelEl = sectionEl.querySelector(':scope > labels > label');
      const secName = (secLabelEl && secLabelEl.getAttribute('description')) || sectionEl.getAttribute('name') || '(sin nombre)';
      const secVisible = sectionEl.getAttribute('visible') !== 'false';
      const fields = [];

      sectionEl.querySelectorAll(':scope > rows > row > cell').forEach(cellEl => {
        const ctrl = cellEl.querySelector(':scope > control');
        if (!ctrl) return;
        const classid = (ctrl.getAttribute('classid') || '').toUpperCase();
        const cellLabelEl = cellEl.querySelector(':scope > labels > label');

        const params = {};
        ctrl.querySelectorAll(':scope > parameters > *').forEach(p => { params[p.tagName] = (p.textContent || '').trim(); });
        // Some grid variants (editable grid, custom PCF datasets) ship classids we
        // don't have hardcoded — fall back to detecting the TargetEntityType/ViewId
        // parameters that only ever appear on a subgrid control, never on a field.
        const looksLikeSubgrid = SUBGRID_CLASSIDS.includes(classid) ||
          (!ctrl.getAttribute('datafieldname') && (params.TargetEntityType || params.ViewId || params.DefaultViewId));

        if (looksLikeSubgrid) {
          const rawViewId = params.ViewId || params.DefaultViewId || '';
          subgrids.push({
            id: ctrl.getAttribute('id') || '(sin id)',
            label: (cellLabelEl && cellLabelEl.getAttribute('description')) || ctrl.getAttribute('id') || 'Subgrid',
            targetEntity: params.TargetEntityType || null,
            viewId: rawViewId ? rawViewId.replace(/[{}]/g, '') : null,
            relationshipName: params.RelationshipName || null,
            tab: tabName,
            section: secName,
          });
          return;
        }

        const dataField = ctrl.getAttribute('datafieldname');
        if (!dataField || seenFields.has(dataField)) return;
        seenFields.add(dataField);
        fields.push({
          logicalName: dataField,
          label: (cellLabelEl && cellLabelEl.getAttribute('description')) || dataField,
          locked: ctrl.getAttribute('disabled') === 'true',
          visible: cellEl.getAttribute('visible') !== 'false',
        });
      });

      if (fields.length) sections.push({ name: secName, visible: secVisible, fields });
    });

    if (sections.length) tabs.push({ name: tabName, visible: tabVisible, sections });
  });

  // Form/field JS event handlers (onLoad, onChange, etc.) live in a flat
  // <events> list at the root — field-level ones carry an "attribute" attr.
  const formEvents = [], fieldEvents = [];
  doc.querySelectorAll('events > event').forEach(ev => {
    const evName    = ev.getAttribute('name') || '';
    const fieldAttr = ev.getAttribute('attribute');
    ev.querySelectorAll('Handler').forEach(hEl => {
      const lib      = hEl.getAttribute('libraryName') || '';
      const fn       = hEl.getAttribute('functionName') || '';
      const disabled = hEl.getAttribute('enabled') === 'false';
      if (fieldAttr != null) fieldEvents.push({ field: fieldAttr, type: evName, lib, fn, disabled });
      else formEvents.push({ type: evName, lib, fn, disabled });
    });
  });

  return { tabs, subgrids, formEvents, fieldEvents };
}

// Extracts the ordered column (field) names shown in a view from its LayoutXML.
function parseLayoutColumns(layoutXml) {
  if (!layoutXml) return [];
  try {
    const doc = new DOMParser().parseFromString(layoutXml, 'application/xml');
    return Array.from(doc.querySelectorAll('row > cell'))
      .map(c => c.getAttribute('name'))
      .filter(Boolean);
  } catch (_) {
    return [];
  }
}

// Resolves a subgrid's RelationshipName against the parent entity's relationship
// graph so we can say *which field* links the child records back to this form.
function resolveSubgridRelationship(relData, entityName, relationshipName) {
  if (!relData || !relationshipName) return null;
  const oneToMany = (relData.OneToManyRelationships || []).find(r => r.SchemaName === relationshipName);
  if (oneToMany) return { type: '1:N', field: oneToMany.ReferencingAttribute, relatedEntity: oneToMany.ReferencingEntity };
  const manyToOne = (relData.ManyToOneRelationships || []).find(r => r.SchemaName === relationshipName);
  if (manyToOne) return { type: 'N:1', field: manyToOne.ReferencingAttribute, relatedEntity: manyToOne.ReferencedEntity };
  const manyToMany = (relData.ManyToManyRelationships || []).find(r => r.SchemaName === relationshipName);
  if (manyToMany) {
    const relatedEntity = manyToMany.Entity1LogicalName === entityName ? manyToMany.Entity2LogicalName : manyToMany.Entity1LogicalName;
    return { type: 'N:N', relatedEntity };
  }
  return null;
}

function isLookupAttr(a) {
  if (!a) return false;
  const t = (a.AttributeTypeName && a.AttributeTypeName.Value) ? a.AttributeTypeName.Value : String(a.AttributeTypeName || '');
  return t === 'LookupType' || t === 'OwnerType' || t === 'CustomerType';
}

async function loadFormSummary(info, api) {
  const formData = await api.getSystemFormXml(info.formId);
  if (!formData || !formData.formxml) throw new Error('No se pudo obtener el FormXML.');

  const parsed = parseFormXmlSummary(formData.formxml);

  const needsRelData = parsed.subgrids.some(sg => sg.relationshipName);
  const [relData, attrsData] = await Promise.all([
    needsRelData ? api.getEntityRelationships(info.entityName).catch(() => null) : Promise.resolve(null),
    api.getEntityAttributes(info.entityName).catch(() => null),
  ]);

  const attrMap = new Map(((attrsData && attrsData.value) || []).map(a => [a.LogicalName, a]));
  parsed.tabs.forEach(tab => tab.sections.forEach(sec => sec.fields.forEach(f => {
    const a = attrMap.get(f.logicalName);
    if (isLookupAttr(a) && a.SchemaName) f.schemaName = a.SchemaName;
  })));

  const subgrids = await Promise.all(parsed.subgrids.map(async sg => {
    const relationshipInfo = resolveSubgridRelationship(relData, info.entityName, sg.relationshipName);
    let viewName = null, columns = [];
    if (sg.viewId) {
      try {
        const v = await api.getSavedQuery(sg.viewId);
        viewName = v.name || null;
        columns = parseLayoutColumns(v.layoutxml);
      } catch (_) {}
    }
    // Live FetchXML actually run by the grid control — same call "Inspeccionar
    // Subgrilla" uses, only reachable through the page context (not the Web API).
    let fetchXml = null;
    if (sg.id && sg.id !== '(sin id)') {
      try {
        const live = await runInPageContext(getSubgridInfo, [sg.id]);
        if (live && !live.error) fetchXml = live.fetchXml || null;
      } catch (_) {}
    }
    return { ...sg, relationshipInfo, viewName, columns, fetchXml };
  }));

  // Web resource JS behind the form/field events, excluding platform system libs.
  const EXCLUDE_LIBS = ['/_static/', 'ClientGlobalContext'];
  const libNames = [...new Set(
    [...parsed.formEvents, ...parsed.fieldEvents]
      .map(e => e.lib)
      .filter(l => l && !EXCLUDE_LIBS.some(ex => l.includes(ex)))
  )];
  const webResources = {};
  await Promise.all(libNames.map(async libName => {
    try {
      const r = await api.rawGet(`/api/data/v9.2/webresourceset?$filter=name eq '${libName}'&$select=name,content&$top=1`);
      if (r && r.value && r.value[0] && r.value[0].content) {
        const bytes = Uint8Array.from(atob(r.value[0].content), c => c.charCodeAt(0));
        webResources[libName] = new TextDecoder('utf-8').decode(bytes);
      }
    } catch (_) {}
  }));

  return {
    entityName: info.entityName,
    formName: info.formName,
    tabs: parsed.tabs,
    subgrids,
    formEvents: parsed.formEvents,
    fieldEvents: parsed.fieldEvents,
    webResources,
  };
}

function buildFormSummaryText(result) {
  const lines = [];
  lines.push(`=== FORMULARIO: ${result.formName || '—'} (${result.entityName}) ===`);
  lines.push('');

  const totalFields = result.tabs.reduce((n, t) => n + t.sections.reduce((m, s) => m + s.fields.length, 0), 0);
  lines.push(`--- CAMPOS (${totalFields}) ---`);
  result.tabs.forEach(tab => {
    lines.push(`📁 ${tab.name}${tab.visible ? '' : ' (oculta)'}`);
    tab.sections.forEach(sec => {
      lines.push(`  📂 ${sec.name}${sec.visible ? '' : ' (oculta)'}`);
      sec.fields.forEach(f => {
        const label = f.label && f.label !== f.logicalName ? ` (${f.label})` : '';
        const schema = f.schemaName ? ` [Schema: ${f.schemaName}]` : '';
        const flags = [!f.visible ? 'oculto' : null, f.locked ? 'bloqueado' : null].filter(Boolean);
        lines.push(`    - ${f.logicalName}${label}${schema}${flags.length ? ' [' + flags.join(', ') + ']' : ''}`);
      });
    });
  });

  lines.push('');
  lines.push(`--- VISTAS / GRILLAS (${result.subgrids.length}) ---`);
  if (!result.subgrids.length) {
    lines.push('(sin subgrids en este formulario)');
  }
  result.subgrids.forEach(sg => {
    lines.push(`🔲 ${sg.label} — Entidad: ${sg.targetEntity || '—'}`);
    lines.push(`  Tab: ${sg.tab}${sg.section ? ' / ' + sg.section : ''}`);
    if (sg.viewName) lines.push(`  Vista: "${sg.viewName}"`);
    if (sg.relationshipInfo) {
      const ri = sg.relationshipInfo;
      if (ri.field) lines.push(`  Relación (${ri.type}): trae registros de ${ri.relatedEntity} vinculados por el campo "${ri.field}"`);
      else lines.push(`  Relación (${ri.type}): vinculada a ${ri.relatedEntity}`);
    } else if (sg.relationshipName) {
      lines.push(`  Relación: ${sg.relationshipName} (no se pudo resolver el campo)`);
    }
    lines.push(`  Columnas mostradas: ${sg.columns.length ? sg.columns.join(', ') : '—'}`);
    if (sg.fetchXml) {
      lines.push('  FetchXML:');
      lines.push(formatXml(sg.fetchXml).split('\n').map(l => '    ' + l).join('\n'));
    }
    lines.push('');
  });

  lines.push(`--- FORM EVENTS (${result.formEvents.length}) ---`);
  if (result.formEvents.length) {
    const byType = {};
    result.formEvents.forEach(e => { (byType[e.type] = byType[e.type] || []).push(e); });
    Object.entries(byType).forEach(([type, evts], i) => {
      if (i > 0) lines.push('');
      lines.push(`${type}:`);
      evts.forEach(e => lines.push(`  ${e.disabled ? '⛔' : '✅'} ${e.lib} → ${e.fn}`));
    });
  } else {
    lines.push('(sin eventos)');
  }
  lines.push('');

  lines.push(`--- FIELD EVENTS (${result.fieldEvents.length}) ---`);
  if (result.fieldEvents.length) {
    const byField = {};
    result.fieldEvents.forEach(e => {
      const key = `${e.field}\x00${e.type}`;
      (byField[key] = byField[key] || { field: e.field, type: e.type, evts: [] }).evts.push(e);
    });
    Object.values(byField).forEach((group, i) => {
      if (i > 0) lines.push('');
      lines.push(`${group.field} (${group.type}):`);
      group.evts.forEach(e => lines.push(`  ${e.disabled ? '⛔' : '✅'} ${e.lib} → ${e.fn}`));
    });
  } else {
    lines.push('(sin eventos)');
  }

  const libNames = Object.keys(result.webResources || {});
  if (libNames.length) {
    libNames.forEach(libName => {
      lines.push('');
      lines.push(`--- WEB RESOURCE: ${libName} ---`);
      lines.push(result.webResources[libName]);
    });
  }

  return lines.join('\n');
}

function buildFormSummaryPanel(result) {
  const panel = h('div', { class: 'xml-panel' });
  const closeBtn = h('button', { class: 'results-close', onclick: () => { state.formSummaryResult = null; renderSidebar(); } }, '✕');
  panel.appendChild(h('div', { class: 'xml-panel-bar' }, h('span', {}, '🧾 Resumen del Formulario'), closeBtn));

  if (result.loading) { panel.appendChild(h('div', { style: 'padding:10px;' }, spinner('Analizando FormXML…'))); return panel; }
  if (result.error)   { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }

  const content = h('div', { style: 'padding:10px;' });

  const text = buildFormSummaryText(result);
  const actions = h('div', { class: 'subgrid-actions', style: 'flex-wrap:wrap;margin-bottom:8px;' });
  const copyBtn = h('button', { class: 'subgrid-btn' }, '📋 Copiar todo');
  copyBtn.addEventListener('click', () => copyText(text, copyBtn));
  actions.appendChild(copyBtn);
  const dlBtn = h('button', { class: 'subgrid-btn' }, '⬇ Descargar .txt');
  dlBtn.addEventListener('click', () => {
    const blob = new Blob([text], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (result.formName || 'form').replace(/[^\w\s-]/g, '').trim() + '-resumen.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  });
  actions.appendChild(dlBtn);
  content.appendChild(actions);

  const totalFields = result.tabs.reduce((n, t) => n + t.sections.reduce((m, s) => m + s.fields.length, 0), 0);
  content.appendChild(h('span', { class: 'meta-section-title' }, `CAMPOS (${totalFields})`));
  result.tabs.forEach(tab => {
    content.appendChild(h('div', { style: 'font-size:12px;font-weight:600;color:#93c5fd;margin:8px 0 2px;' },
      `📁 ${tab.name}${tab.visible ? '' : ' (oculta)'}`));
    tab.sections.forEach(sec => {
      content.appendChild(h('div', { style: 'font-size:11px;font-weight:600;color:#94a3b8;margin:4px 0 2px 10px;' },
        `📂 ${sec.name}${sec.visible ? '' : ' (oculta)'}`));
      const list = h('div', { style: 'margin-left:20px;display:flex;flex-direction:column;gap:2px;' });
      sec.fields.forEach(f => {
        const label = f.label && f.label !== f.logicalName ? ` — ${f.label}` : '';
        const schema = f.schemaName ? ` [Schema: ${f.schemaName}]` : '';
        const flags = [!f.visible ? '👁️‍🗨️ oculto' : null, f.locked ? '🔒 bloqueado' : null].filter(Boolean);
        list.appendChild(h('div', { style: 'font-size:11px;color:#e2e8f0;font-family:monospace;' },
          `${f.logicalName}${label}${schema}${flags.length ? '  [' + flags.join(', ') + ']' : ''}`));
      });
      content.appendChild(list);
    });
  });

  content.appendChild(h('span', { class: 'meta-section-title', style: 'margin-top:12px;display:block;' }, `VISTAS / GRILLAS (${result.subgrids.length})`));
  if (!result.subgrids.length) {
    content.appendChild(h('div', { class: 'dep-empty' }, 'Este formulario no tiene subgrids.'));
  }
  result.subgrids.forEach(sg => {
    const card = h('div', { class: 'biz-rule-card' });
    card.appendChild(h('div', { class: 'biz-rule-name' }, `🔲 ${sg.label} — ${sg.targetEntity || '—'}`));
    card.appendChild(h('div', { style: 'font-size:11px;color:#64748b;margin-top:2px;' }, `📁 ${sg.tab}${sg.section ? ' / ' + sg.section : ''}`));
    if (sg.viewName) card.appendChild(h('div', { style: 'font-size:11px;color:#94a3b8;margin-top:2px;' }, `Vista: "${sg.viewName}"`));
    if (sg.relationshipInfo) {
      const ri = sg.relationshipInfo;
      const relText = ri.field
        ? `Relación (${ri.type}): trae registros de ${ri.relatedEntity} vinculados por el campo "${ri.field}"`
        : `Relación (${ri.type}): vinculada a ${ri.relatedEntity}`;
      card.appendChild(h('div', { style: 'font-size:11px;color:#94a3b8;margin-top:2px;' }, relText));
    } else if (sg.relationshipName) {
      card.appendChild(h('div', { style: 'font-size:11px;color:#fb923c;margin-top:2px;' }, `Relación: ${sg.relationshipName} (no resuelta)`));
    }
    card.appendChild(h('div', { style: 'font-size:11px;color:#94a3b8;margin-top:2px;' },
      `Columnas: ${sg.columns.length ? sg.columns.join(', ') : '—'}`));
    content.appendChild(card);
  });

  panel.appendChild(content);
  return panel;
}

function buildEntityMetadataPanel(result) {
  const FIELD_TYPES = {
    'StringType': 'Texto', 'MemoType': 'Texto multilínea', 'IntegerType': 'Número entero',
    'DecimalType': 'Decimal', 'DoubleType': 'Número flotante', 'MoneyType': 'Moneda',
    'BooleanType': 'Dos opciones', 'DateTimeType': 'Fecha y hora', 'LookupType': 'Búsqueda',
    'OwnerType': 'Propietario', 'PicklistType': 'Conjunto de opciones',
    'MultiSelectPicklistType': 'Conjunto múltiple', 'StateType': 'Estado',
    'StatusType': 'Razón para el estado', 'UniqueidentifierType': 'Identificador único',
    'VirtualType': 'Virtual', 'BigIntType': 'Entero grande', 'EntityNameType': 'Nombre de entidad',
    'ImageType': 'Imagen', 'FileType': 'Archivo',
  };

  const panel = h('div', { class: 'xml-panel' });
  const closeBtn = h('button', { class: 'results-close', onclick: () => { state.entityMetadataResult = null; renderSidebar(); } }, '✕');
  panel.appendChild(h('div', { class: 'xml-panel-bar' },
    h('span', {}, `📊 Metadata — ${result.entityName}`),
    closeBtn
  ));
  if (result.loading) { panel.appendChild(h('div', { style: 'padding:10px;' }, spinner())); return panel; }
  if (result.error)   { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }

  const content = h('div', { style: 'padding:10px;' });

  const dlBtn = h('button', { class: 'form-info-btn', style: 'margin-bottom:8px;' }, '⬇ Descargar JSON');
  dlBtn.addEventListener('click', () => {
    const json = JSON.stringify(result.attributes, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = result.entityName + '-metadata.json';
    a.click();
    URL.revokeObjectURL(a.href);
  });
  content.appendChild(dlBtn);

  const searchInput = h('input', { class: 'meta-search', type: 'text', placeholder: '🔍 Buscar campo…' });
  content.appendChild(searchInput);

  const KEY_SYSTEM = ['statecode','statuscode','createdon','modifiedon','createdby','modifiedby','ownerid'];

  // Exclude VirtualType fields — auxiliary name fields, not real attributes
  const attrs = (result.attributes || []).filter(a => {
    const t = (a.AttributeTypeName && a.AttributeTypeName.Value) ? a.AttributeTypeName.Value : String(a.AttributeTypeName || '');
    return t !== 'VirtualType';
  });

  // Build options maps
  const stateMap = {}, statusMap = {}, statusStateMap = {};
  (result.stateOptions || []).forEach(attr => {
    if (attr.OptionSet && attr.OptionSet.Options) {
      attr.OptionSet.Options.forEach(o => {
        stateMap[o.Value] = (o.Label && o.Label.UserLocalizedLabel && o.Label.UserLocalizedLabel.Label) || String(o.Value);
      });
    }
  });
  (result.statusOptions || []).forEach(attr => {
    if (attr.OptionSet && attr.OptionSet.Options) {
      attr.OptionSet.Options.forEach(o => {
        statusMap[o.Value] = (o.Label && o.Label.UserLocalizedLabel && o.Label.UserLocalizedLabel.Label) || String(o.Value);
        statusStateMap[o.Value] = o.State;
      });
    }
  });
  // "statuscode(v) → statecode(s)" — flags status options whose state id doesn't exist
  function describeStatusOption(v, label) {
    const stateVal = statusStateMap[v];
    if (stateVal == null) return `${label}(${v})[Estado:⚠ sin definir]`;
    const stateLabel = stateMap[stateVal];
    return stateLabel != null
      ? `${label}(${v})[Estado:${stateLabel}(${stateVal})]`
      : `${label}(${v})[Estado:⚠ id ${stateVal} inválido]`;
  }
  const picklistOptions = result.picklistOptions || {};

  const customAttrs = attrs.filter(a => a.IsCustomAttribute);
  const systemAttrs = attrs.filter(a => KEY_SYSTEM.includes(a.LogicalName));

  const copyAllBtn = h('button', { class: 'form-info-btn', style: 'margin:0 0 8px 6px;' }, '📋 Copiar todo');
  copyAllBtn.addEventListener('click', async () => {
    if (copyAllBtn.disabled) return;
    copyAllBtn.disabled = true;
    copyAllBtn.textContent = '⏳ Cargando…';
    const api = window.XrmInspectAPI;
    try {
      const [data, attrData] = await Promise.all([
        api.rawGet(
          `/api/data/v9.2/EntityDefinitions(LogicalName='${result.entityName}')?$select=PrimaryIdAttribute,PrimaryNameAttribute,DisplayName&$expand=OneToManyRelationships,ManyToOneRelationships,ManyToManyRelationships`
        ),
        api.rawGet(
          `/api/data/v9.2/EntityDefinitions(LogicalName='${result.entityName}')?$select=LogicalName&$expand=Attributes`
        ),
      ]);
      const attrDetailMap = new Map((attrData.Attributes || []).map(a => [a.LogicalName, a]));

      // Parallel: views, workflows, business rules, actions
      const en = result.entityName;
      const [viewsRes, formsRes, wfRes, brRes, actionsRes] = await Promise.all([
        api.rawGet(`/api/data/v9.2/savedqueries?$filter=returnedtypecode eq '${en}' and querytype ne 64&$select=name,querytype,statecode,modifiedon&$orderby=name&$top=200`).catch(() => null),
        api.rawGet(`/api/data/v9.2/systemforms?$filter=objecttypecode eq '${en}' and type eq 2&$select=name,type,ismanaged&$top=200`).catch(() => null),
        api.rawGet(`/api/data/v9.2/workflows?$filter=primaryentity eq '${en}' and (category eq 0 or category eq 5)&$select=name,category,statecode,createdon,modifiedon,workflowid&$orderby=name&$top=200`).catch(() => null),
        api.rawGet(`/api/data/v9.2/workflows?$filter=primaryentity eq '${en}' and category eq 2&$select=name,statecode,createdon,modifiedon&$orderby=name&$top=200`).catch(() => null),
        api.rawGet(`/api/data/v9.2/workflows?$filter=primaryentity eq '${en}' and category eq 3&$select=name,statecode,createdon,modifiedon&$orderby=name&$top=200`).catch(() => null),
      ]);

      // Sequential: plugin steps (filters → steps → plugintypes → assemblies)
      let pluginStepsGroups = null;
      try {
        const filtersRes = await api.rawGet(`/api/data/v9.2/sdkmessagefilters?$filter=primaryobjecttypecode eq '${en}'&$select=sdkmessagefilterid`);
        const filterIds = (filtersRes.value || []).map(f => f.sdkmessagefilterid);
        if (filterIds.length) {
          const allSteps = [];
          for (let i = 0; i < filterIds.length; i += 5) {
            const chunk = filterIds.slice(i, i + 5);
            const fe = chunk.map(id => `_sdkmessagefilterid_value eq ${id}`).join(' or ');
            try {
              const stepsRes = await api.rawGet(`/api/data/v9.2/sdkmessageprocessingsteps?$filter=(${fe})&$select=name,statecode,stage,_plugintypeid_value,sdkmessageprocessingstepid,modifiedon&$expand=sdkmessageid($select=name)&$top=200`);
              allSteps.push(...(stepsRes.value || []));
            } catch (_) {}
          }
          const ptIds = [...new Set(allSteps.map(s => s._plugintypeid_value).filter(Boolean))];
          const ptMap = new Map();
          for (let i = 0; i < ptIds.length; i += 10) {
            const chunk = ptIds.slice(i, i + 10);
            const fe = chunk.map(id => `plugintypeid eq ${id}`).join(' or ');
            try {
              const ptRes = await api.rawGet(`/api/data/v9.2/plugintypes?$filter=(${fe})&$select=plugintypeid,assemblyname,_pluginassemblyid_value`);
              (ptRes.value || []).forEach(pt => ptMap.set(pt.plugintypeid, pt));
            } catch (_) {}
          }
          const asmIds = [...new Set([...ptMap.values()].map(pt => pt._pluginassemblyid_value).filter(Boolean))];
          const asmMap = new Map();
          for (let i = 0; i < asmIds.length; i += 10) {
            const chunk = asmIds.slice(i, i + 10);
            const fe = chunk.map(id => `pluginassemblyid eq ${id}`).join(' or ');
            try {
              const asmRes = await api.rawGet(`/api/data/v9.2/pluginassemblies?$filter=(${fe})&$select=pluginassemblyid,name,version,content`);
              (asmRes.value || []).forEach(asm => asmMap.set(asm.pluginassemblyid, asm));
            } catch (_) {}
          }
          const byAsm = new Map();
          allSteps.forEach(step => {
            const pt  = ptMap.get(step._plugintypeid_value);
            const asm = pt ? asmMap.get(pt._pluginassemblyid_value) : null;
            const key = (asm ? asm.pluginassemblyid : null) || step._plugintypeid_value || 'unknown';
            if (!byAsm.has(key)) byAsm.set(key, {
              name:      asm ? asm.name    : (pt ? pt.assemblyname : '?'),
              version:   asm ? asm.version : '',
              content:   asm ? (asm.content || '') : '',
              assemblyId: key,
              steps: [],
            });
            byAsm.get(key).steps.push(step);
          });
          pluginStepsGroups = [...byAsm.values()];
        }
      } catch (_) {}

      const lines = [];
      const dn = (data.DisplayName && data.DisplayName.UserLocalizedLabel && data.DisplayName.UserLocalizedLabel.Label) || '';
      lines.push(`=== ENTIDAD: ${result.entityName} ===`);
      if (dn) lines.push(`Nombre: ${dn}`);
      lines.push(`Clave primaria: ${data.PrimaryIdAttribute || '—'}`);
      lines.push(`Campo nombre: ${data.PrimaryNameAttribute || '—'}`);
      lines.push('');
      const allAttrs = (result.attributes || []).filter(a => {
        const t = (a.AttributeTypeName && a.AttributeTypeName.Value) ? a.AttributeTypeName.Value : String(a.AttributeTypeName || '');
        if (t === 'VirtualType' || a.AttributeType === 'Virtual') return false;
        const ln = a.LogicalName || '';
        if (!a.IsCustomAttribute && a.IsValidForRead && a.AttributeType === 'String' &&
            (ln.endsWith('name') || ln.endsWith('yominame'))) return false;
        return true;
      });
      const custA = allAttrs.filter(a => a.IsCustomAttribute);
      const sysA  = allAttrs.filter(a => !a.IsCustomAttribute);
      lines.push(`--- CAMPOS (${custA.length} custom + ${sysA.length} system) ---`);
      [...custA, ...sysA].forEach(a => {
        const d      = attrDetailMap.get(a.LogicalName) || a;
        const rawType  = (a.AttributeTypeName && a.AttributeTypeName.Value) ? a.AttributeTypeName.Value : String(a.AttributeTypeName || '');
        const friendly = FIELD_TYPES[rawType] || rawType;
        const attrDN   = (a.DisplayName && a.DisplayName.UserLocalizedLabel && a.DisplayName.UserLocalizedLabel.Label) || '';
        const reqVal   = (a.RequiredLevel && a.RequiredLevel.Value) ? a.RequiredLevel.Value : '';
        let typeDesc = friendly;
        if (rawType === 'LookupType' || rawType === 'OwnerType' || rawType === 'CustomerType') {
          const targets = (d.Targets || []).join(', ');
          if (targets) typeDesc += ' → ' + targets;
          if (d.SchemaName) typeDesc += ` [Schema: ${d.SchemaName}]`;
        } else if (rawType === 'PicklistType' || rawType === 'MultiSelectPicklistType') {
          const opts = picklistOptions[a.LogicalName] || [];
          if (opts.length) {
            typeDesc = 'OptionSet: ' + opts.map(o => {
              const lbl = (o.Label && o.Label.UserLocalizedLabel && o.Label.UserLocalizedLabel.Label) || String(o.Value);
              return `${lbl}(${o.Value})`;
            }).join(', ');
          }
        } else if (rawType === 'StateType') {
          const entries = Object.entries(stateMap);
          if (entries.length) typeDesc = 'OptionSet: ' + entries.map(([v, l]) => `${l}(${v})`).join(', ');
        } else if (rawType === 'StatusType') {
          const entries = Object.entries(statusMap);
          if (entries.length) typeDesc = 'OptionSet: ' + entries.map(([v, l]) => describeStatusOption(v, l)).join(', ');
        } else if (rawType === 'StringType' || rawType === 'MemoType') {
          if (d.MaxLength != null) typeDesc += `[MaxLength=${d.MaxLength}]`;
        } else if (rawType === 'IntegerType' || rawType === 'DecimalType' || rawType === 'DoubleType' || rawType === 'MoneyType' || rawType === 'BigIntType') {
          if (d.MinValue != null && d.MaxValue != null) typeDesc += `[${d.MinValue}-${d.MaxValue}]`;
        }
        const flags = [];
        if (d.SourceType === 1) flags.push('Calculado');
        else if (d.SourceType === 2) flags.push('Resumen');
        if (reqVal === 'ApplicationRequired') flags.push('Requerido');
        else if (reqVal === 'SystemRequired') flags.push('Req.Sistema');
        if (flags.length) typeDesc += ' [' + flags.join(', ') + ']';
        const parts = [a.LogicalName];
        if (attrDN) parts.push(attrDN);
        parts.push(typeDesc);
        lines.push(parts.join(' | '));
      });
      lines.push('');
      const oneMany = (data.OneToManyRelationships || []).slice().sort((a, b) => a.SchemaName.localeCompare(b.SchemaName));
      lines.push(`--- 1:N RELATIONSHIPS (${oneMany.length}) ---`);
      oneMany.forEach(r => lines.push(`${r.SchemaName} | related: ${r.ReferencingEntity} | via: ${r.ReferencingAttribute}`));
      lines.push('');
      const manyOne = (data.ManyToOneRelationships || []).slice().sort((a, b) => a.SchemaName.localeCompare(b.SchemaName));
      lines.push(`--- N:1 RELATIONSHIPS (${manyOne.length}) ---`);
      manyOne.forEach(r => lines.push(`${r.SchemaName} | related: ${r.ReferencedEntity} | via: ${r.ReferencingAttribute}`));
      lines.push('');
      const manyMany = (data.ManyToManyRelationships || []).slice().sort((a, b) => a.SchemaName.localeCompare(b.SchemaName));
      lines.push(`--- N:N RELATIONSHIPS (${manyMany.length}) ---`);
      manyMany.forEach(r => {
        const rel = (r.Entity1LogicalName === result.entityName) ? r.Entity2LogicalName : r.Entity1LogicalName;
        lines.push(`${r.SchemaName} | related: ${rel}`);
      });

      // statecode priority for workflows: 1 (Activo) > 0 (Borrador) > 2 (Inactivo)
      function wfPriority(sc) { return sc === 1 ? 0 : sc === 0 ? 1 : 2; }
      function wfIcon(sc) { return sc === 1 ? '✅' : sc === 2 ? '❌' : '📝'; }
      function dedupByName(arr) {
        const map = new Map();
        arr.forEach(w => {
          const cur = map.get(w.name);
          if (!cur) { map.set(w.name, w); return; }
          const wp = wfPriority(w.statecode), cp = wfPriority(cur.statecode);
          if (wp < cp) { map.set(w.name, w); return; }
          if (wp === cp && (w.modifiedon || '') > (cur.modifiedon || '')) map.set(w.name, w);
        });
        return [...map.values()].sort((a, b) => wfPriority(a.statecode) - wfPriority(b.statecode));
      }

      // VIEWS
      const QUERY_TYPE_NAMES = { 0: 'Principal', 1: 'Personal', 2: 'Vista asociada', 4: 'Búsqueda rápida', 8192: 'Búsqueda avanzada' };
      const views = ((viewsRes && viewsRes.value) || []).slice().sort((a, b) => a.statecode - b.statecode);
      lines.push('');
      lines.push(`--- VISTAS (${views.length}) ---`);
      views.forEach(v => {
        const typeName   = QUERY_TYPE_NAMES[v.querytype] || `Tipo ${v.querytype}`;
        const stateLabel = v.statecode === 0 ? 'Activa' : 'Inactiva';
        lines.push(`${v.statecode === 0 ? '✅' : '❌'} ${v.name} | ${typeName} | ${stateLabel}`);
      });

      // FORMULARIOS
      const FORM_TYPE_NAMES = { 2: 'Principal', 6: 'Creación rápida', 7: 'Tarjeta', 0: 'Panel de actividades', 1: 'Panel de actividades', 5: 'Móvil', 11: 'Diálogo' };
      const forms = ((formsRes && formsRes.value) || []).filter(f => f.type !== 0).slice().sort((a, b) => {
        if (a.type !== b.type) return a.type - b.type;
        return (a.name || '').localeCompare(b.name || '');
      });
      // Fetch formxml for each form to compute hash
      const formXmlMap = {};
      await Promise.all(forms.map(async f => {
        try {
          const r = await api.rawGet(`/api/data/v9.2/systemforms(${f.formid})?$select=formxml`);
          if (r && r.formxml) formXmlMap[f.formid] = shortHash(r.formxml);
        } catch (_) {}
      }));
      lines.push('');
      lines.push(`--- FORMULARIOS (${forms.length}) ---`);
      forms.forEach(f => {
        const typeName = FORM_TYPE_NAMES[f.type] || `Tipo ${f.type}`;
        const icon     = f.ismanaged === false ? '✅' : '🔒';
        const hash     = formXmlMap[f.formid] ? ` | Hash: ${formXmlMap[f.formid]}` : '';
        lines.push(`${icon} ${f.name} | ${typeName}${hash}`);
      });

      function shortHash(base64str) {
        if (!base64str) return '(sin contenido)';
        let h = 0x811c9dc5;
        for (let i = 0; i < Math.min(base64str.length, 50000); i++) {
          h ^= base64str.charCodeAt(i);
          h = (Math.imul(h, 0x01000193) >>> 0);
        }
        return (h >>> 0).toString(16).padStart(8, '0');
      }

      // PLUGIN STEPS
      if (pluginStepsGroups !== null) {
        const STAGES = { 10: 'PreValidation', 20: 'PreOperation', 40: 'PostOperation' };
        const ASM_EXCLUDE = ['Microsoft.', 'System.', 'mscorlib', 'msdyn_', 'Dynamics.', 'msdyncrmWorkflowTools', 'LAT.WorkflowUtilities', 'Kaskela'];
        const filteredGroups = pluginStepsGroups
          .filter(g => !ASM_EXCLUDE.some(prefix => g.name.startsWith(prefix)))
          .map(g => ({ ...g, steps: g.steps.filter(s => s.name && s.name.trim()) }))
          .filter(g => g.steps.length > 0)
          .sort((a, b) => {
            const aHasActive = a.steps.some(s => s.statecode === 0) ? 0 : 1;
            const bHasActive = b.steps.some(s => s.statecode === 0) ? 0 : 1;
            return aHasActive - bHasActive;
          });
        const totalSteps = filteredGroups.reduce((s, g) => s + g.steps.length, 0);
        lines.push('');
        lines.push(`--- PLUGIN STEPS (${totalSteps}) ---`);
        filteredGroups.forEach(group => {
          const asmLabel = group.name + (group.version ? ' v' + group.version : '') + ` (id: ${group.assemblyId})`;
          lines.push(`${asmLabel} | Hash: ${shortHash(group.content)}`);
          group.steps.forEach(step => {
            const msgName   = (step.sdkmessageid && step.sdkmessageid.name) || '';
            const stageName = STAGES[step.stage] || String(step.stage);
            lines.push(`  ${step.statecode === 0 ? '✅' : '❌'} ${step.name} | ${stageName} | ${msgName}`);
          });
        });
      }

      // PROCESOS (Workflows & Flows)
      const CAT_NAMES = { 0: 'Proceso', 5: 'Modern Flow' };
      const wfs = dedupByName((wfRes && wfRes.value) || []);
      lines.push('');
      lines.push(`--- PROCESOS (${wfs.length}) ---`);
      wfs.forEach(w => lines.push(`${wfIcon(w.statecode)} ${w.name} | ${CAT_NAMES[w.category] || `Cat${w.category}`}`));

      // WORKFLOW ASSEMBLIES — extract assembly refs from active workflow XAML
      const activeWfs = wfs.filter(w => w.statecode === 1 && w.workflowid);
      const xamlWfs = await Promise.all(
        activeWfs.map(w =>
          api.rawGet(`/api/data/v9.2/workflows(${w.workflowid})?$select=name,xaml,modifiedon`).catch(() => null)
        )
      );
      const WF_ASM_EXCLUDED = [
        'msdyncrmWorkflowTools', 'LAT.WorkflowUtilities', 'Kaskela',
        'Microsoft.', 'System.', 'mscorlib', 'msdyn_', 'Dynamics.',
      ];
      // assemblyName → [{ name, modifiedon }] of workflows that reference it
      const asmToWfs = new Map();
      xamlWfs.forEach((wfDetail, i) => {
        if (!wfDetail || !wfDetail.xaml) return;
        const refs = new Set();
        for (const m of wfDetail.xaml.matchAll(/AssemblyQualifiedName="([^"]+)"/g)) {
          const parts = m[1].split(',').map(p => p.trim());
          if (parts.length >= 2) refs.add(parts[1]);
        }
        for (const m of wfDetail.xaml.matchAll(/;assembly=([A-Za-z][A-Za-z0-9._]+?)(?:,|\s|")/g)) {
          refs.add(m[1].trim());
        }
        [...refs]
          .filter(r => r && r.length > 2 && !WF_ASM_EXCLUDED.some(ex => r.startsWith(ex)))
          .forEach(asmName => {
            if (!asmToWfs.has(asmName)) asmToWfs.set(asmName, []);
            asmToWfs.get(asmName).push({
              name: wfDetail.name || activeWfs[i].name,
              modifiedon: wfDetail.modifiedon || '',
            });
          });
      });
      const uniqueAsmNames = [...asmToWfs.keys()];
      const asmDetailResults = await Promise.all(
        uniqueAsmNames.map(n =>
          api.rawGet(`/api/data/v9.2/pluginassemblies?$filter=name eq '${n}'&$select=name,version,pluginassemblyid,content&$top=1`).catch(() => null)
        )
      );
      lines.push('');
      lines.push(`--- WORKFLOW ASSEMBLIES (${uniqueAsmNames.length}) ---`);
      uniqueAsmNames.forEach((asmName, i) => {
        const rec = asmDetailResults[i] && (asmDetailResults[i].value || [])[0];
        const ver = rec ? (rec.version || '') : '';
        lines.push(`${asmName}${ver ? ' v' + ver : ''} | Hash: ${shortHash(rec ? rec.content : null)}`);
        (asmToWfs.get(asmName) || []).forEach(wf => {
          lines.push(`  Usado por: ${wf.name}`);
        });
      });

      // REGLAS DE NEGOCIO
      const brs = dedupByName((brRes && brRes.value) || []);
      lines.push('');
      lines.push(`--- REGLAS DE NEGOCIO (${brs.length}) ---`);
      brs.forEach(w => lines.push(`${wfIcon(w.statecode)} ${w.name}`));

      // ACCIONES
      const acts = dedupByName((actionsRes && actionsRes.value) || []);
      lines.push('');
      lines.push(`--- ACCIONES (${acts.length}) ---`);
      acts.forEach(w => lines.push(`${wfIcon(w.statecode)} ${w.name}`));

      await navigator.clipboard.writeText(lines.join('\n'));
      copyAllBtn.textContent = '✓ Copiado';
    } catch (e) {
      copyAllBtn.textContent = '⚠ Error';
    }
    setTimeout(() => { copyAllBtn.disabled = false; copyAllBtn.textContent = '📋 Copiar todo'; }, 2000);
  });
  content.appendChild(copyAllBtn);

  // Forms table
  const PANEL_FORM_TYPES = { 2: 'Principal', 6: 'Creación rápida', 7: 'Tarjeta', 1: 'Panel de actividades', 5: 'Móvil', 11: 'Diálogo' };
  const panelForms = (result.forms || []).slice().sort((a, b) => {
    if (a.type !== b.type) return a.type - b.type;
    return (a.name || '').localeCompare(b.name || '');
  });
  if (panelForms.length) {
    content.appendChild(h('span', { class: 'meta-section-title' }, `FORMULARIOS (${panelForms.length})`));
    const fTable = h('table', { class: 'meta-table' });
    fTable.appendChild(h('tr', {},
      h('th', {}, 'Nombre'),
      h('th', {}, 'Tipo'),
      h('th', {}, ''),
      h('th', {}, 'Modificado')
    ));
    panelForms.forEach(f => {
      const typeName = PANEL_FORM_TYPES[f.type] || `Tipo ${f.type}`;
      fTable.appendChild(h('tr', {},
        h('td', {}, f.name || ''),
        h('td', { style: 'color:#94a3b8;font-size:11px;' }, typeName),
        h('td', { style: 'font-size:12px;' }, f.ismanaged === false ? '✅' : '🔒'),
        h('td', { style: 'color:#94a3b8;font-size:11px;' }, (f.modifiedon || '').substring(0, 10))
      ));
    });
    content.appendChild(fTable);
  }

  function buildMetaTable(attrList) {
    const table = h('table', { class: 'meta-table' });
    table.appendChild(h('tr', {},
      h('th', {}, 'Nombre lógico'),
      h('th', {}, 'Nombre visible'),
      h('th', {}, 'Tipo'),
      h('th', {}, 'Req'),
      h('th', {}, 'Calc'),
      h('th', {}, 'Creado'),
      h('th', {})
    ));
    attrList.forEach(a => {
      const rawType = (a.AttributeTypeName && a.AttributeTypeName.Value) ? a.AttributeTypeName.Value : String(a.AttributeTypeName || '—');
      const typeName = FIELD_TYPES[rawType] || rawType;
      const reqLevel = (a.RequiredLevel && a.RequiredLevel.Value) ? a.RequiredLevel.Value : String(a.RequiredLevel || '—');
      const isRequired = reqLevel === 'ApplicationRequired' || reqLevel === 'SystemRequired';
      const reqDisplay = reqLevel === 'ApplicationRequired' ? 'Req' : reqLevel === 'SystemRequired' ? 'Sys' : '';
      const sourceType = a.SourceType;
      const calcDisplay = sourceType === 1 ? '📐' : sourceType === 2 ? '🔄' : '';
      const displayName = (a.DisplayName && a.DisplayName.UserLocalizedLabel && a.DisplayName.UserLocalizedLabel.Label)
        ? a.DisplayName.UserLocalizedLabel.Label : '';

      // Option labels for state/status/picklist fields
      let optStr = '';
      if (a.LogicalName === 'statecode' && Object.keys(stateMap).length)
        optStr = Object.entries(stateMap).map(([v,l]) => `${l}(${v})`).join(', ');
      else if (a.LogicalName === 'statuscode' && Object.keys(statusMap).length)
        optStr = Object.entries(statusMap).map(([v,l]) => describeStatusOption(v, l)).join(', ');
      else if ((rawType === 'PicklistType' || rawType === 'MultiSelectPicklistType') && picklistOptions[a.LogicalName]) {
        const opts = picklistOptions[a.LogicalName];
        optStr = opts.slice(0, 5).map(o => {
          const lbl = (o.Label && o.Label.UserLocalizedLabel && o.Label.UserLocalizedLabel.Label) || String(o.Value);
          return `${lbl}(${o.Value})`;
        }).join(', ') + (opts.length > 5 ? `, +${opts.length - 5}` : '');
      }

      const cpBtn = h('button', { class: 'form-info-btn', style: 'padding:1px 5px;font-size:10px;' }, '📋');
      cpBtn.title = 'Copiar nombre lógico';
      cpBtn.addEventListener('click', () => {
        navigator.clipboard.writeText(a.LogicalName).catch(() => {});
        cpBtn.textContent = '✓';
        setTimeout(() => { cpBtn.textContent = '📋'; }, 900);
      });

      const typeCell = h('td', {});
      typeCell.appendChild(document.createTextNode(typeName));
      if (optStr) typeCell.appendChild(h('div', { style: 'font-size:10px;color:#94a3b8;margin-top:1px;' }, optStr));

      const createdStr = a.CreatedOn ? a.CreatedOn.slice(0, 10) : '—';

      table.appendChild(h('tr', {},
        h('td', { class: a.IsCustomAttribute ? 'meta-custom' : '' }, a.LogicalName),
        h('td', { style: 'color:#94a3b8;font-size:11px;' }, displayName),
        typeCell,
        h('td', { class: isRequired ? 'meta-required' : '', style: 'font-size:10px;' }, reqDisplay),
        h('td', { style: 'font-size:12px;' }, calcDisplay),
        h('td', { style: 'font-size:10px;color:#94a3b8;white-space:nowrap;' }, createdStr),
        h('td', {}, cpBtn)
      ));
    });
    return table;
  }

  const customSection = h('div', {});
  const systemSection = h('div', {});
  content.appendChild(customSection);
  content.appendChild(systemSection);

  function renderSections(filter) {
    const fl = filter.toLowerCase();
    customSection.innerHTML = '';
    const filteredCustom = fl ? customAttrs.filter(a =>
      a.LogicalName.toLowerCase().includes(fl) ||
      ((a.DisplayName && a.DisplayName.UserLocalizedLabel && a.DisplayName.UserLocalizedLabel.Label) || '').toLowerCase().includes(fl)
    ) : customAttrs;
    if (filteredCustom.length) {
      customSection.appendChild(h('span', { class: 'meta-section-title' }, `CAMPOS CUSTOM (${filteredCustom.length})`));
      customSection.appendChild(buildMetaTable(filteredCustom));
    }
    systemSection.innerHTML = '';
    const filteredSystem = fl ? systemAttrs.filter(a => a.LogicalName.toLowerCase().includes(fl)) : systemAttrs;
    if (filteredSystem.length) {
      systemSection.appendChild(h('span', { class: 'meta-section-title' }, 'CAMPOS DEL SISTEMA'));
      systemSection.appendChild(buildMetaTable(filteredSystem));
    }
    if (!filteredCustom.length && !filteredSystem.length) {
      customSection.appendChild(h('div', { class: 'dep-empty' }, 'Sin resultados.'));
    }
  }

  searchInput.addEventListener('input', () => renderSections(searchInput.value));
  renderSections('');

  panel.appendChild(content);
  return panel;
}

function buildFormFeatureSection() {
  const section = h('div', { class: 'feature-section' });

  section.appendChild(buildCollapsibleSection('info', '📋 Info del Formulario', true, (c) => {
    c.appendChild(buildFormInfoCard());
  }));

  section.appendChild(buildCollapsibleSection('inspectors', '🔍 Inspectores', true, (c) => {
    c.appendChild(buildFieldInspectorFeature());
    c.appendChild(buildUnlockFieldFeature());
    c.appendChild(buildShowHiddenFieldsFeature());
    c.appendChild(buildSubgridInspectorFeature());
    c.appendChild(buildLogicalNameOverlayFeature());
  }));

  section.appendChild(buildCollapsibleSection('recordData', '📄 Datos del Registro', true, (c) => {
    c.appendChild(buildFieldValuesFeature());
    c.appendChild(buildUnsavedDiffFeature());
  }));

  section.appendChild(buildCollapsibleSection('dependencies', '🔗 Dependencias', false, (c) => {
    c.appendChild(buildFieldDependencyFeature());
    c.appendChild(buildPluginChainFeature());
  }));

  section.appendChild(buildCollapsibleSection('utilities', '🛠 Utilidades', false, (c) => {
    c.appendChild(buildBusinessRulesFeature());
    c.appendChild(buildRelatedTablesFeature());
    c.appendChild(buildRolePrivilegeMatrixFeature());
  }));

  return section;
}
