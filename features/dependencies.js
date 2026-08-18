// XrmInspect — dependencies.js
// Field dependency explorer + plugin execution chain (form context)

function buildFieldDependencyFeature() {
  const c = h('div', {});
  const noInfo = !state.formInfo;
  const btn = h('button', { class: state.pickingDeps ? 'feature-btn active' : 'feature-btn' },
    h('span', { class: 'feature-icon' }, '🕸️'),
    h('span', { class: 'feature-text' },
      h('div', { class: 'feature-name' }, state.pickingDeps ? 'Hacé clic en un campo…' : '¿Qué usa este campo?'),
      h('div', { class: 'feature-desc' }, noInfo
        ? 'Requiere Info del Formulario — cargala primero'
        : 'Encuentra flows, plugins, formularios, vistas y reglas de negocio que usan este campo')
    )
  );
  if (noInfo) {
    btn.disabled = true;
    btn.title = 'Cargá la Info del Formulario primero para habilitar el análisis de dependencias';
    c.appendChild(btn);
    c.appendChild(buildFormInfoRequiredNote());
  } else {
    btn.addEventListener('click', () => state.pickingDeps ? cancelPicking() : startDepsPick());
    c.appendChild(btn);
  }
  if (state.fieldDepsResult) c.appendChild(buildFieldDepsResult(state.fieldDepsResult));
  if (state.pickingDeps) c.appendChild(h('div', { class: 'click-hint' }, '👆 Hacé clic en un campo para analizar sus dependencias'));
  return c;
}

function startDepsPick() {
  state.pickingDeps = true;
  state.pickingField = state.pickingUnlock = state.pickingSubgrid = false;
  renderSidebar();
  enablePickHoverHighlight();
  showPickCursor();
  document.addEventListener('click',   onDepsFieldClick, true);
  document.addEventListener('keydown', _onPickEsc,       true);
}

async function onDepsFieldClick(e) {
  const host = document.getElementById('xrminspect-host');
  if (host && host.contains(e.target)) return;
  e.preventDefault(); e.stopPropagation();
  flashSelectedElement(e.target);
  cancelPicking();

  const fieldName = getFieldNameFromElement(e.target);
  if (!fieldName) {
    state.fieldDepsResult = { error: 'No se pudo determinar el nombre del campo. Hacé clic directamente sobre él.' };
    renderSidebar();
    return;
  }

  state.fieldDepsResult = { loading: true, fieldName };
  renderSidebar();

  const api = window.XrmInspectAPI;
  if (!api) {
    state.fieldDepsResult = { error: 'Módulo API no cargado. Recargá la extensión.' };
    renderSidebar();
    return;
  }

  try {
    // Step 1: Get entity name from form context
    const formInfo = state.formInfo;
    if (!formInfo || !formInfo.entityName) {
      state.fieldDepsResult = { error: 'Cargá la Info del Formulario primero para obtener el nombre de la entidad.' };
      renderSidebar();
      return;
    }

    // Step 2: Retrieve attribute metadata to get MetadataId
    const meta = await api.getAttributeMetadata(formInfo.entityName, fieldName);
    if (!meta || !meta.MetadataId) {
      state.fieldDepsResult = { error: `Metadatos de atributo no encontrados para: ${fieldName}` };
      renderSidebar();
      return;
    }

    // Step 3: Retrieve dependencies
    const depsData = await api.getFieldDependencies(meta.MetadataId);
    const deps = depsData.value || [];

    state.fieldDepsResult = {
      fieldName,
      entityName: formInfo.entityName,
      metadataId: meta.MetadataId,
      displayName: meta.DisplayName && meta.DisplayName.UserLocalizedLabel ? meta.DisplayName.UserLocalizedLabel.Label : fieldName,
      deps,
    };
  } catch (err) {
    state.fieldDepsResult = { error: err.message || String(err) };
  }
  renderSidebar();
}

function buildFieldDepsResult(result) {
  const panel = h('div', { class: 'result-panel visible border-purple' });
  panel.appendChild(resultCloseButton(() => { state.fieldDepsResult = null; renderSidebar(); }));
  if (result.loading) { panel.appendChild(spinner(`Buscando dependencias de "${result.fieldName}"…`)); return panel; }
  if (result.error)   { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }

  panel.appendChild(h('div', { class: 'result-title' }, `Dependencias — ${result.displayName || result.fieldName}`));

  if (!result.deps || !result.deps.length) {
    panel.appendChild(h('div', { class: 'dep-empty', style: 'padding:0' }, 'No se encontraron dependencias para este campo.'));
    return panel;
  }

  // Group by component type category
  const grouped = {};
  for (const g of DEP_GROUPS) grouped[g.key] = [];
  for (const dep of result.deps) {
    const typeNum = dep.dependentcomponenttype;
    const info = COMP_TYPE[typeNum] || { name: `Component (${typeNum})`, group: 'other', icon: '📦' };
    const entry = { dep, info };
    (grouped[info.group] = grouped[info.group] || []).push(entry);
  }
  // Ensure all group arrays exist
  for (const g of DEP_GROUPS) { if (!grouped[g.key]) grouped[g.key] = []; }

  const orgUrl = window.XrmInspectAPI ? window.XrmInspectAPI.getOrgUrl() : '';

  for (const g of DEP_GROUPS) {
    const items = grouped[g.key] || [];
    const groupEl = buildDepGroup(g.label, items, orgUrl);
    panel.appendChild(groupEl);
  }
  return panel;
}

function buildDepGroup(label, items, orgUrl) {
  const grp = h('div', { class: 'dep-group' });
  const header = h('div', { class: 'dep-group-header' },
    h('span', { class: 'dep-group-title' }, label),
    h('span', { class: 'dep-group-count' }, String(items.length)),
    h('span', { class: `dep-group-chevron${items.length ? ' open' : ''}` }, '›')
  );
  const itemsEl = h('div', { class: `dep-items${items.length ? ' open' : ''}` });

  if (items.length === 0) {
    itemsEl.appendChild(h('div', { class: 'dep-empty' }, 'Ninguno'));
  } else {
    items.forEach(({ dep, info }) => {
      const objId = dep.dependentcomponentobjectid;
      const shortId = objId ? objId.replace(/[{}]/g, '').substring(0, 8) + '…' : '—';
      const solutionName = dep.dependentcomponentbasesolutionname || '';

      const item = h('div', { class: 'dep-item' },
        h('span', { class: 'dep-item-icon' }, info.icon),
        h('div', { class: 'dep-item-info' },
          h('div', { class: 'dep-item-name' }, shortId + (solutionName ? ` [${solutionName}]` : '')),
          h('div', { class: 'dep-item-type' }, info.name)
        )
      );

      // Open button — navigate to the Dynamics record for this component
      if (objId && orgUrl) {
        const openBtn = h('button', { class: 'dep-open-btn' }, 'Abrir');
        const recordUrl = buildComponentUrl(orgUrl, dep.dependentcomponenttype, objId.replace(/[{}]/g, ''));
        if (recordUrl) {
          openBtn.addEventListener('click', () => window.open(recordUrl, '_blank'));
        } else {
          openBtn.disabled = true;
          openBtn.title = 'No hay enlace directo disponible para este tipo de componente.';
        }
        item.appendChild(openBtn);
      }
      itemsEl.appendChild(item);
    });
  }

  // Toggle collapse
  header.addEventListener('click', () => {
    const chevron = header.querySelector('.dep-group-chevron');
    const open = itemsEl.classList.toggle('open');
    chevron.classList.toggle('open', open);
  });

  grp.appendChild(header);
  grp.appendChild(itemsEl);
  return grp;
}

// Build a Dynamics direct-link URL for a component based on its type number.
// Always strips existing braces from objectId before re-wrapping with { }.
function buildComponentUrl(orgUrl, typeNum, objectId) {
  const cleanId = objectId.replace(/[{}]/g, '');

  // Cloud Flows / Power Automate (type 29) — prefer Maker Portal when envId is in the URL
  if (typeNum === 29) {
    const envMatch = window.location.pathname.match(/\/environments\/([^/]+)/);
    const envId = envMatch ? envMatch[1] : null;
    if (envId) return `https://make.powerapps.com/environments/${envId}/flows/${cleanId}/detail`;
    return `${orgUrl}/main.aspx?etn=workflow&pagetype=entityrecord&id={${cleanId}}`;
  }

  const entityMap = {
    20:  'sdkmessageprocessingstep',  // Plugin step
    23:  'pluginassembly',
    24:  'plugintype',
    26:  'systemform',
    28:  'savedquery',
    44:  'workflow',                  // Business rules are workflow records
    55:  'webresource',
    60:  'systemform',
    61:  'savedquery',
    62:  'userquery',
    80:  'pluginassembly',
  };
  const etn = entityMap[typeNum];
  if (!etn) return null;
  return `${orgUrl}/main.aspx?etn=${etn}&pagetype=entityrecord&id={${cleanId}}`;
}

function buildPluginChainFeature() {
  const c = h('div', {});
  const noInfo = !state.formInfo;
  const isLoading = state.pluginChainResult && state.pluginChainResult.loading;

  const btn = h('button', { class: isLoading ? 'feature-btn active' : 'feature-btn' },
    h('span', { class: 'feature-icon' }, '🔌'),
    h('span', { class: 'feature-text' },
      h('div', { class: 'feature-name' }, 'Cadena de Plugins de la Entidad'),
      h('div', { class: 'feature-desc' }, noInfo
        ? 'Requiere Info del Formulario — cargala primero'
        : 'Pasos: Pre-Validación → Pre-Op → Post-Op')
    )
  );

  if (noInfo) {
    btn.disabled = true;
    btn.title = 'Cargá la Info del Formulario primero para habilitar la búsqueda de la cadena de plugins';
    c.appendChild(btn);
    c.appendChild(buildFormInfoRequiredNote());
  } else {
    btn.addEventListener('click', async () => {
      if (isLoading) return;
      const info = state.formInfo;

      if (!window.XrmInspectAPI) {
        state.pluginChainResult = { error: 'Módulo API no cargado.' };
        renderSidebar();
        return;
      }

      state.pluginChainResult = { loading: true, entityName: info.entityName };
      renderSidebar();

      try {
        const data = await window.XrmInspectAPI.getPluginSteps(info.entityName);
        state.pluginChainResult = {
          entityName: info.entityName,
          steps: data.value || [],
          warnings: data.warnings || [],
        };
      } catch (err) {
        state.pluginChainResult = { error: err.message || String(err) };
      }
      renderSidebar();
    });
    c.appendChild(btn);
  }

  if (state.pluginChainResult) c.appendChild(buildPluginChainResult(state.pluginChainResult));
  return c;
}

function buildPluginChainResult(result) {
  const panel = h('div', { class: 'result-panel visible border-orange' });
  panel.appendChild(resultCloseButton(() => { state.pluginChainResult = null; renderSidebar(); }));
  if (result.loading) { panel.appendChild(spinner(`Cargando plugins para "${result.entityName}"…`)); return panel; }
  if (result.error)   { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }

  const title = `Cadena de Plugins — ${result.entityName} (${result.steps.length} paso${result.steps.length !== 1 ? 's' : ''})`;
  panel.appendChild(h('div', { class: 'result-title' }, title));

  if (result.warnings && result.warnings.length) {
    panel.appendChild(h('div', { class: 'warn-box', style: 'margin-bottom:8px' },
      `⚠ La cadena de plugins puede estar incompleta — ${result.warnings.length} lote(s) fallaron al cargar.`
    ));
  }

  if (!result.steps.length) {
    panel.appendChild(h('div', { class: 'dep-empty', style: 'padding:0' }, 'No se encontraron pasos de plugin activos para esta entidad.'));
    return panel;
  }

  // Group by stage
  const byStage = { 10: [], 20: [], 30: [], 40: [] };
  result.steps.forEach(step => {
    const s = step.stage || 40;
    if (!byStage[s]) byStage[s] = [];
    byStage[s].push(step);
  });

  for (const [stageNum, stageInfo] of Object.entries(PLUGIN_STAGE)) {
    const stageSteps = byStage[stageNum] || [];
    if (!stageSteps.length) continue;

    const sec = h('div', { class: 'stage-section' });
    sec.appendChild(h('div', { class: `stage-label stage-${stageInfo.cls}` }, stageInfo.label));

    stageSteps.forEach(step => {
      const pluginName = step.plugintypeid ? step.plugintypeid.name : (step['plugintypeid@OData.Community.Display.V1.FormattedValue'] || '(plugin desconocido)');
      const assemblyName = step.plugintypeid ? step.plugintypeid.assemblyname : '';
      const msgName = step.sdkmessageid ? step.sdkmessageid.name : (step['sdkmessageid@OData.Community.Display.V1.FormattedValue'] || '');
      const isAsync = step.mode === 1;
      const stepName = step.name || pluginName;

      const stepEl = h('div', { class: 'plugin-step' },
        h('div', { class: 'plugin-step-name' }, stepName),
        h('div', { class: 'plugin-step-meta' },
          msgName ? h('span', { class: 'step-tag msg' }, msgName) : null,
          h('span', { class: `step-tag ${isAsync ? 'async' : 'sync'}` }, isAsync ? 'Asíncrono' : 'Síncrono'),
          step.rank != null ? h('span', { class: 'step-tag' }, `Orden: ${step.rank}`) : null,
          assemblyName ? h('span', { class: 'step-tag' }, assemblyName) : null,
          step.filteringattributes ? h('span', { class: 'step-tag' }, `Campos: ${step.filteringattributes}`) : null,
        )
      );
      sec.appendChild(stepEl);
    });
    panel.appendChild(sec);
  }
  return panel;
}
