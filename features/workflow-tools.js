// XrmInspect — workflow-tools.js
// Workflow context section: XAML copy/download for classic processes

function buildWorkflowSection() {
  const section = h('div', { class: 'feature-section' });
  const params = new URLSearchParams(window.location.search);
  const rawId = params.get('id');
  const workflowId = rawId ? rawId.replace(/[{}]/g, '') : null;

  if (!workflowId) {
    section.appendChild(h('div', { class: 'warn-box' },
      '⚠ No se pudo detectar un ID de workflow en la URL.'
    ));
    return section;
  }

  section.appendChild(buildWorkflowToolsFeature(workflowId));
  return section;
}

function buildWorkflowToolsFeature(workflowId) {
  const c = h('div', {});
  const btn = h('button', { class: 'feature-btn' },
    h('span', { class: 'feature-icon' }, '⚙'),
    h('span', { class: 'feature-text' },
      h('div', { class: 'feature-name' }, 'Herramientas de Workflow'),
      h('div', { class: 'feature-desc' }, 'Descargar o copiar el XAML del proceso')
    )
  );
  btn.addEventListener('click', async () => {
    if (state.workflowResult && state.workflowResult.loading) return;
    state.workflowResult = { loading: true, workflowId };
    renderSidebar();
    const api = window.XrmInspectAPI;
    if (!api) { state.workflowResult = { error: 'Módulo API no cargado.' }; renderSidebar(); return; }
    try {
      const data = await api.getWorkflowXaml(workflowId);
      state.workflowResult = { workflowId, name: data.name, xaml: data.xaml, entity: data.primaryentity, statecode: data.statecode };
    } catch (err) {
      state.workflowResult = { error: err.message };
    }
    renderSidebar();
  });
  c.appendChild(btn);
  if (state.workflowResult) c.appendChild(buildWorkflowResult(state.workflowResult));
  return c;
}

function buildWorkflowResult(result) {
  const panel = h('div', { class: 'result-panel visible border-orange' });
  if (result.loading) { panel.appendChild(spinner('Cargando XAML del workflow…')); return panel; }
  if (result.error)   { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }

  const stateLabel = result.statecode === 1 ? 'Activo' : result.statecode === 0 ? 'Borrador' : `Estado ${result.statecode}`;
  panel.appendChild(h('div', { class: 'result-title' }, result.name || 'Workflow'));
  if (result.entity) panel.appendChild(h('div', { class: 'result-row' },
    h('span', { class: 'result-label' }, 'Entidad'),
    h('span', { class: 'result-value' }, result.entity)
  ));
  panel.appendChild(h('div', { class: 'result-row' },
    h('span', { class: 'result-label' }, 'Estado'),
    h('span', { class: 'result-value' }, stateLabel)
  ));

  if (result.xaml) {
    const actions = h('div', { class: 'subgrid-actions', style: 'flex-wrap:wrap;gap:4px;margin-top:8px;' });

    const copyBtn = h('button', { class: 'subgrid-btn' }, 'Copiar XAML');
    copyBtn.addEventListener('click', () => copyText(result.xaml, copyBtn));
    actions.appendChild(copyBtn);

    const dlBtn = h('button', { class: 'subgrid-btn' }, '⬇ Descargar XAML');
    dlBtn.addEventListener('click', () => {
      const blob = new Blob([result.xaml], { type: 'application/xaml+xml' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = (result.name || 'workflow').replace(/[^\w\s-]/g, '').trim() + '.xaml';
      a.click();
      URL.revokeObjectURL(a.href);
    });
    actions.appendChild(dlBtn);
    panel.appendChild(actions);
  } else {
    panel.appendChild(h('div', { class: 'warn-box', style: 'margin-top:8px' },
      '⚠ No se encontró XAML. Este workflow puede ser un flujo moderno de Power Automate en lugar de un proceso clásico.'
    ));
  }
  return panel;
}
