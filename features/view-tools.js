// XrmInspect — view-tools.js
// View context section: FetchXML + LayoutXML viewer, view editor link

function buildViewSection() {
  const section = h('div', { class: 'feature-section' });
  const params = new URLSearchParams(window.location.search);
  const rawViewId = params.get('viewid') || params.get('view');
  const viewId = rawViewId ? rawViewId.replace(/[{}]/g, '') : null;
  const entityName = params.get('etn') || 'Unknown';

  if (!viewId) {
    section.appendChild(h('div', { class: 'warn-box' },
      '⚠ No se pudo detectar un ID de vista en la URL. Navegá directamente a una vista de entidad para usar Herramientas de Vista.'
    ));
    return section;
  }

  section.appendChild(buildViewToolsFeature(viewId, entityName));
  section.appendChild(buildCompareRecordsFeature(entityName, viewId));
  return section;
}

// ── Comparar Registros entre Entornos ────────────────────────────────────────
// Runs the *current view's* own filter/order (so it exports exactly the record
// set the view shows, not the whole table) but swaps the view's display columns
// for every field on the entity, since the point is a full export to diff by
// hand against another environment — not just the handful of columns the view
// happens to show. Keyed by the primary name (not GUID, which never matches
// across orgs) so the same export from DEV and PROD can be pasted into a diff tool.

function buildCompareRecordsFeature(entityName, viewId) {
  const c = h('div', {});
  const isLoading = state.compareRecordsResult && state.compareRecordsResult.loading;
  const btn = h('button', { class: 'feature-btn', disabled: !!isLoading });
  btn.appendChild(h('span', { class: 'feature-icon' }, '🧬'));
  btn.appendChild(h('span', { class: 'feature-text' },
    h('div', { class: 'feature-name' }, isLoading ? 'Exportando registros…' : 'Comparar Registros (Entornos)'),
    h('div', { class: 'feature-desc' }, 'Exporta todos los campos de los registros de esta vista, para diff manual DEV/PROD')
  ));

  btn.addEventListener('click', async () => {
    if (isLoading) return;
    if (state.compareRecordsResult) { state.compareRecordsResult = null; renderSidebar(); return; }
    state.compareRecordsResult = { loading: true, entityName };
    renderSidebar();
    const api = window.XrmInspectAPI;
    if (!api) { state.compareRecordsResult = { error: 'Módulo API no cargado.' }; renderSidebar(); return; }
    try {
      const [attrsData, keyData, viewData] = await Promise.all([
        api.getEntityAttributes(entityName),
        api.getEntityKeyAttributes(entityName),
        api.getSavedQuery(viewId),
      ]);
      const primaryName = keyData.PrimaryNameAttribute;

      const attrs = (attrsData.value || []).filter(a => {
        const t = (a.AttributeTypeName && a.AttributeTypeName.Value) ? a.AttributeTypeName.Value : String(a.AttributeTypeName || '');
        return t !== 'VirtualType';
      });
      const fieldNames = [...new Set(attrs.map(a => a.LogicalName))].sort();
      if (primaryName && !fieldNames.includes(primaryName)) fieldNames.unshift(primaryName);
      if (!fieldNames.length) throw new Error('No se encontraron campos en esta entidad.');

      const entitySetName = await api.getEntitySetName(entityName);

      // Take the view's own FetchXML as-is (filter, order, link-entities) and
      // just replace its <attribute> columns with the full field list above —
      // that way the exported record set matches what the view actually shows.
      if (!viewData || !viewData.fetchxml) throw new Error('No se pudo obtener el FetchXML de la vista.');
      const viewDoc = new DOMParser().parseFromString(viewData.fetchxml, 'application/xml');
      const entityEl = viewDoc.querySelector('fetch > entity');
      if (!entityEl) throw new Error('FetchXML de la vista inválido.');
      entityEl.querySelectorAll(':scope > attribute').forEach(el => el.remove());
      fieldNames.forEach(f => {
        const attrEl = viewDoc.createElement('attribute');
        attrEl.setAttribute('name', f);
        entityEl.insertBefore(attrEl, entityEl.firstChild);
      });
      const fetchXml = new XMLSerializer().serializeToString(viewDoc);

      const records = await api.executeFetchXmlAll(entitySetName, fetchXml);
      state.compareRecordsResult = { entityName, primaryName, fieldNames, records };
    } catch (err) {
      state.compareRecordsResult = { entityName, error: err.message };
    }
    renderSidebar();
  });

  c.appendChild(btn);
  if (state.compareRecordsResult) c.appendChild(buildCompareRecordsPanel(state.compareRecordsResult));
  return c;
}

// Prefer the FormattedValue annotation (label for lookups/optionsets — the
// value that's actually comparable across environments), falling back to the
// raw attribute, then the lookup's "_field_value" form.
function formatCompareFieldValue(record, field) {
  const directFv = record[field + '@OData.Community.Display.V1.FormattedValue'];
  if (directFv != null) return directFv;
  const lookupKey = '_' + field + '_value';
  if (Object.prototype.hasOwnProperty.call(record, lookupKey)) {
    const lookupFv = record[lookupKey + '@OData.Community.Display.V1.FormattedValue'];
    return lookupFv != null ? lookupFv : record[lookupKey];
  }
  return record[field] === undefined ? null : record[field];
}

function buildCompareRecordsPanel(result) {
  const panel = h('div', { class: 'xml-panel' });
  const closeBtn = h('button', { class: 'results-close', onclick: () => { state.compareRecordsResult = null; renderSidebar(); } }, '✕');
  panel.appendChild(h('div', { class: 'xml-panel-bar' }, h('span', {}, '🧬 Exportar Registros para Comparar'), closeBtn));

  if (result.loading) { panel.appendChild(h('div', { style: 'padding:10px;' }, spinner('Exportando registros…'))); return panel; }
  if (result.error)   { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }

  const content = h('div', { style: 'padding:10px;' });

  const lines = [];
  lines.push(`=== ${result.entityName} — ${result.records.length} registro(s) ===`);
  lines.push(`Campos: ${result.fieldNames.join(', ')}`);
  lines.push('');
  result.records.forEach(rec => {
    const title = result.primaryName ? formatCompareFieldValue(rec, result.primaryName) : null;
    lines.push(`--- ${title == null ? '(sin nombre)' : title} ---`);
    result.fieldNames.forEach(f => {
      if (f === result.primaryName) return;
      const v = formatCompareFieldValue(rec, f);
      lines.push(`${f}: ${v == null ? '(vacío)' : v}`);
    });
    lines.push('');
  });
  const text = lines.join('\n');

  const actions = h('div', { class: 'subgrid-actions', style: 'flex-wrap:wrap;' });
  const copyBtn = h('button', { class: 'subgrid-btn' }, '📋 Copiar todo');
  copyBtn.addEventListener('click', () => copyText(text, copyBtn));
  actions.appendChild(copyBtn);
  const dlBtn = h('button', { class: 'subgrid-btn' }, '⬇ Descargar .txt');
  dlBtn.addEventListener('click', () => {
    const blob = new Blob([text], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${result.entityName}-registros.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  });
  actions.appendChild(dlBtn);
  content.appendChild(actions);

  content.appendChild(h('div', { style: 'font-size:10px;color:#64748b;margin:6px 0;' },
    `${result.records.length} registro(s) · ${result.fieldNames.length} campo(s) (todos los de la entidad, según el filtro/orden de esta vista). ` +
    'Los GUID se omiten a propósito porque nunca coinciden entre entornos — copiá este texto en cada entorno (DEV, PROD) y comparalo con un diff.'
  ));

  content.appendChild(h('pre', {}, text));

  panel.appendChild(content);
  return panel;
}

function buildViewToolsFeature(viewId, entityName) {
  const c = h('div', {});
  const btn = h('button', { class: 'feature-btn' },
    h('span', { class: 'feature-icon' }, '📄'),
    h('span', { class: 'feature-text' },
      h('div', { class: 'feature-name' }, 'Herramientas de Vista'),
      h('div', { class: 'feature-desc' }, `Entidad: ${entityName}`)
    )
  );
  btn.addEventListener('click', async () => {
    if (state.viewResult && state.viewResult.loading) return;
    state.viewResult = { loading: true, viewId, entityName };
    renderSidebar();
    const api = window.XrmInspectAPI;
    if (!api) { state.viewResult = { error: 'Módulo API no cargado.' }; renderSidebar(); return; }
    try {
      const data = await api.getSavedQuery(viewId);
      state.viewResult = { viewId, entityName, name: data.name, fetchXml: data.fetchxml, layoutXml: data.layoutxml };
    } catch (err) {
      state.viewResult = { error: err.message };
    }
    renderSidebar();
  });
  c.appendChild(btn);
  if (state.viewResult) c.appendChild(buildViewResult(state.viewResult));
  return c;
}

function buildViewResult(result) {
  const panel = h('div', { class: 'result-panel visible border-teal' });
  panel.appendChild(resultCloseButton(() => { state.viewResult = null; renderSidebar(); }));
  if (result.loading) { panel.appendChild(spinner('Cargando definición de vista…')); return panel; }
  if (result.error)   { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }

  panel.appendChild(h('div', { class: 'result-title' }, result.name || 'Vista'));

  // /tools/vieweditor/viewManager.aspx is the same retired classic web
  // client page that /tools/formEditor/ was — dead on modern UCI-only orgs.
  // Same fix as the form editor: deep-link into the maker portal instead,
  // which needs the entity logical name (unavailable outside an etn context).
  if (result.viewId && result.entityName && result.entityName !== 'Unknown' && window.XrmInspectAPI) {
    const api = window.XrmInspectAPI;
    const editViewBtn = h('button', { class: 'subgrid-btn' }, 'Editar Vista');
    editViewBtn.addEventListener('click', async () => {
      editViewBtn.disabled = true; editViewBtn.textContent = '…';
      try {
        const [envId, solutionId] = await Promise.all([
          api.getEnvironmentId(),
          api.getDefaultSolutionId(),
        ]);
        if (!envId || !solutionId) throw new Error('Sin EnvironmentId/SolutionId');
        window.open(`https://make.powerapps.com/e/${envId}/s/${solutionId}/entity/${result.entityName}/view/edit/${result.viewId}`, '_blank');
      } catch (_) { editViewBtn.textContent = '⚠'; }
      setTimeout(() => { editViewBtn.disabled = false; editViewBtn.textContent = 'Editar Vista'; }, 1500);
    });
    panel.appendChild(h('div', { class: 'subgrid-actions', style: 'margin-bottom:4px;' }, editViewBtn));
  }

  function xmlActionRow(label, xml) {
    if (!xml) return null;
    const formatted = formatXml(xml);
    const row = h('div', { class: 'subgrid-actions', style: 'flex-wrap:wrap;gap:4px;margin-top:6px;' });

    const copyBtn = h('button', { class: 'subgrid-btn' }, `Copiar ${label}`);
    copyBtn.addEventListener('click', () => copyText(formatted, copyBtn));
    row.appendChild(copyBtn);

    const dlBtn = h('button', { class: 'subgrid-btn' }, `⬇ Descargar ${label}`);
    dlBtn.addEventListener('click', () => {
      const blob = new Blob([formatted], { type: 'application/xml' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (result.name || 'view').replace(/[^\w\s-]/g, '').trim() + '-' + label.toLowerCase().replace(/\s+/g, '') + '.xml';
      a.click();
      URL.revokeObjectURL(a.href);
    });
    row.appendChild(dlBtn);
    return row;
  }

  const fetchRow = xmlActionRow('FetchXML', result.fetchXml);
  const layoutRow = xmlActionRow('LayoutXML', result.layoutXml);
  if (fetchRow) panel.appendChild(fetchRow);
  if (layoutRow) panel.appendChild(layoutRow);
  return panel;
}
