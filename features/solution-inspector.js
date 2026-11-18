// XrmInspect — solution-inspector.js
// Solution context: component list + summary by type

function buildSolutionSection() {
  const section = h('div', { class: 'feature-section' });

  // Confirm a Dynamics org URL is available (native host or resolved via make.powerapps.com)
  const orgUrl = window.XrmInspectAPI ? window.XrmInspectAPI.getOrgUrl() : '';
  const isDynamicsHost = orgUrl.includes('dynamics.com');
  if (!isDynamicsHost) {
    section.appendChild(buildOrgUrlRequiredNote());
    return section;
  }

  section.appendChild(buildSolutionInspectorFeature());
  section.appendChild(buildLazyFeatureSection('features/solution-checker.js', 'buildMissingDepsFeature',
    { icon: '❌', name: 'Verificar Dependencias Faltantes', desc: 'Buscar dependencias no resueltas antes de exportar' }));
  section.appendChild(buildLazyFeatureSection('features/debug-plugins.js', 'buildDebugPluginsFeature',
    { icon: '🔍', name: 'Debug Plugin Resolution', desc: 'Trazar resolución de assemblies tipo-91/92 a consola' }));
  section.appendChild(buildLazyFeatureSection('features/debug-webresources.js', 'buildDebugWebResourcesFeature',
    { icon: '🌐', name: 'Debug Web Resources', desc: 'Trazar resolución de formularios tipo-26 a consola' }));
  return section;
}

// On make.powerapps.com the current tab's host isn't the Dataverse org host,
// so api.js's getOrgUrl() falls back to window.location.host (make.powerapps.com
// itself) unless tryResolveOrgUrl() has resolved the real org URL via Xrm.Utility
// in the page. That resolution used to run automatically on every navigation —
// now it only runs when the user clicks this button.
function buildOrgUrlRequiredNote() {
  const row = h('div', { class: 'warn-box', style: 'margin-top:6px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;' },
    '⚠ Las herramientas de solución requieren una URL de org Dynamics. Navegá a la solución dentro de tu entorno Dynamics, o resolvé la URL del org si estás en make.powerapps.com.'
  );
  const resolveBtn = h('button', { class: 'btn-primary', style: 'padding:3px 10px;font-size:11px;flex-shrink:0;' }, 'Resolver URL del Org');
  resolveBtn.addEventListener('click', async () => {
    resolveBtn.disabled = true;
    resolveBtn.textContent = '…';
    await tryResolveOrgUrl();
    renderSidebar();
  });
  row.appendChild(resolveBtn);
  return row;
}

function buildSolutionInspectorFeature() {
  const c = h('div', {});
  const isLoading = state.solutionCompsResult && state.solutionCompsResult.loading;

  const btn = h('button', { class: isLoading ? 'feature-btn active' : 'feature-btn' },
    h('span', { class: 'feature-icon' }, '📦'),
    h('span', { class: 'feature-text' },
      h('div', { class: 'feature-name' }, 'Inspector de Solución'),
      h('div', { class: 'feature-desc' }, 'Listar todos los componentes, marcar dependencias auto-añadidas')
    )
  );

  btn.addEventListener('click', async () => {
    if (isLoading) return;
    await loadSolutionComponents();
  });

  c.appendChild(btn);
  if (state.solutionCompsResult) c.appendChild(buildSolutionCompsResult(state.solutionCompsResult));
  return c;
}

function buildDefaultSolutionWarning() {
  return h('div', { class: 'warn-box' },
    h('strong', {}, '⚠ Solución predeterminada detectada'),
    h('div', { style: 'margin-top:6px;font-size:12px;line-height:1.5;' },
      'Esta solución contiene todos los componentes del sistema y no puede ser inspeccionada. ',
      'Abrí una solución específica para usar estas herramientas.'
    )
  );
}

async function loadSolutionComponents() {
  closeSiblingPanels('solutionResults', 'solutionCompsResult');
  const api = window.XrmInspectAPI;
  if (!api) { state.solutionCompsResult = { error: 'Módulo API no cargado.' }; renderSidebar(); return; }

  const urlInfo = getSolutionInfoFromUrl();
  if (!urlInfo || !urlInfo.id) {
    state.solutionCompsResult = { error: 'No se pudo detectar el ID de solución de la URL actual. Abrí un registro de solución específico.' };
    renderSidebar();
    return;
  }

  state.solutionCompsResult = { loading: true };
  renderSidebar();

  try {
    // Get solution record to fetch uniquename (needed for the summary endpoint)
    const sol = await api.getSolutionById(urlInfo.id);
    const uniqueName = sol.uniquename;
    const friendlyName = sol.friendlyname;
    state.solutionInfo = { id: urlInfo.id, uniquename: uniqueName, friendlyname: friendlyName, version: sol.version };

    if (isDefaultSolution(sol)) {
      state.solutionCompsResult = { defaultSolution: true };
      renderSidebar();
      return;
    }

    const data = await api.getSolutionComponents(urlInfo.id);
    state.solutionCompsResult = {
      friendlyname: friendlyName,
      uniquename: uniqueName,
      version: sol.version,
      components: data.value || [],
    };
  } catch (err) {
    state.solutionCompsResult = { error: err.message || String(err) };
  }
  renderSidebar();
}

function buildSolutionCompsResult(result) {
  const panel = h('div', { class: 'result-panel visible' });
  panel.appendChild(resultCloseButton(() => { state.solutionCompsResult = null; renderSidebar(); }));
  if (result.loading)        { panel.appendChild(spinner('Cargando componentes de solución…')); return panel; }
  if (result.defaultSolution){ panel.appendChild(buildDefaultSolutionWarning()); return panel; }
  if (result.error)          { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }

  const comps = result.components || [];
  const manualCount = comps.filter(c => c.rootcomponentbehavior !== 1).length;
  const autoCount = comps.length - manualCount;

  panel.appendChild(h('div', { class: 'result-title' }, result.friendlyname || result.uniquename));
  panel.appendChild(h('div', { class: 'result-row' },
    h('span', { class: 'result-label' }, 'Versión'), h('span', { class: 'result-value' }, result.version || '—')
  ));
  panel.appendChild(h('div', { class: 'result-row' },
    h('span', { class: 'result-label' }, 'Nombre Único'), h('span', { class: 'result-value' }, result.uniquename || '—')
  ));
  panel.appendChild(h('div', { class: 'result-row' },
    h('span', { class: 'result-label' }, 'Componentes'),
    h('span', { class: 'result-value' }, `${comps.length} total · ${manualCount} manual · ${autoCount} auto-dep`)
  ));

  if (!comps.length) {
    panel.appendChild(h('div', { class: 'dep-empty', style: 'padding:4px 0' }, 'No se encontraron componentes.'));
    return panel;
  }

  // Group by componenttype, sorted by count descending
  const typeGroups = new Map();
  comps.forEach(c => {
    const t = c.componenttype;
    if (!typeGroups.has(t)) typeGroups.set(t, { manual: 0, auto: 0 });
    const g = typeGroups.get(t);
    if (c.rootcomponentbehavior === 1) g.auto++; else g.manual++;
  });
  const sortedTypes = Array.from(typeGroups.entries())
    .sort((a, b) => (b[1].manual + b[1].auto) - (a[1].manual + a[1].auto));

  const filterInput = h('input', { class: 'sol-filter', placeholder: 'Filtrar por tipo…', type: 'text' });
  const listEl = h('div', { class: 'sol-list' });

  function renderTypeGroups(filter) {
    listEl.innerHTML = '';
    const fl = filter.toLowerCase();
    sortedTypes.forEach(([typeNum, g]) => {
      const typeInfo = SOL_COMP_TYPE[typeNum];
      const typeName = typeInfo ? typeInfo.name : `Tipo ${typeNum}`;
      const icon = typeInfo ? typeInfo.icon : '📦';
      if (fl && !typeName.toLowerCase().includes(fl)) return;
      const total = g.manual + g.auto;
      const badges = h('div', { style: 'display:flex;gap:4px;align-items:center;flex-shrink:0;' });
      if (g.manual) badges.appendChild(h('span', { class: 'sol-manual-badge' }, `${g.manual} manual`));
      if (g.auto)   badges.appendChild(h('span', { class: 'sol-auto-badge' }, `${g.auto} auto-dep`));
      listEl.appendChild(h('div', { class: 'sol-comp' },
        h('span', { class: 'sol-comp-icon' }, icon),
        h('div', { class: 'sol-comp-info' },
          h('div', { class: 'sol-comp-name' }, typeName),
          h('div', { class: 'sol-comp-type' }, `${total} componente${total !== 1 ? 's' : ''}`)
        ),
        badges
      ));
    });
    if (!listEl.children.length) {
      listEl.appendChild(h('div', { class: 'dep-empty', style: 'padding:8px 4px' }, 'Ningún componente coincide con el filtro.'));
    }
  }

  filterInput.addEventListener('input', () => renderTypeGroups(filterInput.value));
  renderTypeGroups('');

  panel.appendChild(filterInput);
  panel.appendChild(listEl);
  return panel;
}
