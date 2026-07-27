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
  return section;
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
  if (result.loading) { panel.appendChild(spinner('Cargando definición de vista…')); return panel; }
  if (result.error)   { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }

  panel.appendChild(h('div', { class: 'result-title' }, result.name || 'Vista'));

  if (result.viewId) {
    const editViewBtn = h('button', { class: 'subgrid-btn' }, 'Editar Vista');
    editViewBtn.addEventListener('click', async () => {
      const api = window.XrmInspectAPI;
      const orgUrl2 = api ? api.getOrgUrl() : window.location.origin;
      const vid = result.viewId;
      let url = `${orgUrl2}/tools/vieweditor/viewManager.aspx?id=%7b${vid}%7d`;
      if (result.entityName && result.entityName !== 'Unknown' && api) {
        try {
          const meta = await api.getEntityMetadataId(result.entityName);
          if (meta && meta.MetadataId) {
            url = `${orgUrl2}/tools/vieweditor/viewManager.aspx?id=%7b${vid}%7d&entityId=%7b${meta.MetadataId}%7d`;
          }
        } catch (_) {}
      }
      window.open(url, '_blank');
    });
    panel.appendChild(h('div', { class: 'subgrid-actions', style: 'margin-bottom:4px;' }, editViewBtn));
  }

  function xmlActionRow(label, xml) {
    if (!xml) return null;
    const row = h('div', { class: 'subgrid-actions', style: 'flex-wrap:wrap;gap:4px;margin-top:6px;' });

    const copyBtn = h('button', { class: 'subgrid-btn' }, `Copiar ${label}`);
    copyBtn.addEventListener('click', () => copyText(xml, copyBtn));
    row.appendChild(copyBtn);

    const dlBtn = h('button', { class: 'subgrid-btn' }, `⬇ Descargar ${label}`);
    dlBtn.addEventListener('click', () => {
      const blob = new Blob([xml], { type: 'application/xml' });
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
