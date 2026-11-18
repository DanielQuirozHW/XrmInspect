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
  closeSiblingPanels('dependencyResults', 'fieldDepsResult');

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

    // Step 4: RetrieveDependenciesForDelete never returns the dependent
    // component's name, only its componenttype + objectid — resolve real
    // names (and, for type 29, the category that tells workflow/business
    // rule/modern flow apart) with one batched query per component type.
    await resolveDependencyNames(deps, api);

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

// Maps a componenttype number to where its real name lives. workflow (29)
// also fetches `category` so callers can tell classic workflow (0), business
// rule (2) and modern Power Automate flow (5) apart — they're all rows in the
// same `workflow` table, sharing componenttype 29.
const COMPONENT_NAME_SOURCES = {
  26: { entitySet: 'savedqueries',              idField: 'savedqueryid',              nameField: 'name' },
  29: { entitySet: 'workflows',                 idField: 'workflowid',                nameField: 'name', extraSelect: ['category'] },
  59: { entitySet: 'savedqueryvisualizations',  idField: 'savedqueryvisualizationid', nameField: 'name' },
  60: { entitySet: 'systemforms',               idField: 'formid',                    nameField: 'name' },
  61: { entitySet: 'webresourceset',            idField: 'webresourceid',             nameField: 'name' },
  90: { entitySet: 'plugintypes',               idField: 'plugintypeid',              nameField: 'name' },
  91: { entitySet: 'pluginassemblies',          idField: 'pluginassemblyid',          nameField: 'name' },
  92: { entitySet: 'sdkmessageprocessingsteps', idField: 'sdkmessageprocessingstepid',nameField: 'name' },
};

// Mutates each dep in place, adding _resolvedName (and _resolvedCategory for
// workflows/flows/business rules) when its componenttype is resolvable.
// Deps of a type with no known name source (e.g. raw Attribute/Relationship
// dependencies) are left alone — the renderer falls back to "(sin nombre)".
async function resolveDependencyNames(deps, api) {
  const idsByType = new Map();
  deps.forEach(dep => {
    const src = COMPONENT_NAME_SOURCES[dep.dependentcomponenttype];
    if (!src || !dep.dependentcomponentobjectid) return;
    const id = dep.dependentcomponentobjectid.replace(/[{}]/g, '');
    if (!idsByType.has(dep.dependentcomponenttype)) idsByType.set(dep.dependentcomponenttype, new Set());
    idsByType.get(dep.dependentcomponenttype).add(id);
  });
  if (!idsByType.size) return;

  const recordsByType = new Map();
  await Promise.all([...idsByType.entries()].map(async ([type, idSet]) => {
    const src = COMPONENT_NAME_SOURCES[type];
    const map = await api.batchGetNames(src.entitySet, src.idField, src.nameField, [...idSet], src.extraSelect);
    recordsByType.set(type, map);
  }));

  deps.forEach(dep => {
    const src = COMPONENT_NAME_SOURCES[dep.dependentcomponenttype];
    if (!src || !dep.dependentcomponentobjectid) return;
    const id = dep.dependentcomponentobjectid.replace(/[{}]/g, '').toLowerCase();
    const record = recordsByType.get(dep.dependentcomponenttype) && recordsByType.get(dep.dependentcomponenttype).get(id);
    if (!record) return;
    dep._resolvedName = record[src.nameField];
    if (src.extraSelect && src.extraSelect.includes('category')) dep._resolvedCategory = record.category;
  });
}

// category on the workflow table: 0=classic Workflow, 2=Business Rule,
// 5=modern (cloud) Flow — see CLAUDE.md / form-info.js CAT_NAMES for the same
// convention already used elsewhere in this codebase.
function workflowCategoryInfo(category) {
  if (category === 2) return { name: 'Regla de Negocio', group: 'rules', icon: '📜' };
  if (category === 5) return { name: 'Flow (Power Automate)', group: 'flows', icon: '🔁' };
  return { name: 'Workflow', group: 'flows', icon: '🔁' };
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

  // Group by component type category — workflow (29) is split into
  // Workflow/Regla de Negocio/Flow subgroups using the category resolved by
  // resolveDependencyNames(), since all three share componenttype 29.
  const grouped = {};
  for (const g of DEP_GROUPS) grouped[g.key] = [];
  for (const dep of result.deps) {
    const typeNum = dep.dependentcomponenttype;
    const info = typeNum === 29
      ? workflowCategoryInfo(dep._resolvedCategory)
      : (COMP_TYPE[typeNum] || { name: `Componente (tipo ${typeNum})`, group: 'other', icon: '📦' });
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
      // Never show the raw GUID as if it were a name — resolveDependencyNames()
      // fills _resolvedName for every componenttype we know how to look up;
      // anything else (e.g. raw Attribute/Relationship deps) falls back to a
      // labeled placeholder instead of a meaningless GUID fragment.
      const displayName = dep._resolvedName || `(sin nombre) — ${info.name}`;
      const solutionName = dep.dependentcomponentbasesolutionname || '';

      const item = h('div', { class: 'dep-item' },
        h('span', { class: 'dep-item-icon' }, info.icon),
        h('div', { class: 'dep-item-info' },
          h('div', { class: 'dep-item-name' }, displayName + (solutionName ? ` [${solutionName}]` : '')),
          h('div', { class: 'dep-item-type' }, info.name)
        )
      );

      // Open button — resolves the URL on click (form/view editor links and the
      // modern-flow link need extra Web API round trips: entity/env/solution id
      // — see getOpenUrl) rather than precomputing it synchronously at render time.
      if (objId && orgUrl) {
        const openBtn = h('button', { class: 'dep-open-btn' }, 'Abrir');
        openBtn.addEventListener('click', async () => {
          openBtn.disabled = true;
          const orig = openBtn.textContent;
          openBtn.textContent = '…';
          try {
            const url = await getOpenUrl(orgUrl, dep.dependentcomponenttype, objId.replace(/[{}]/g, ''), dep, window.XrmInspectAPI);
            if (url) { window.open(url, '_blank'); openBtn.textContent = orig; openBtn.disabled = false; return; }
            openBtn.textContent = '⚠ Sin enlace';
          } catch (_) {
            openBtn.textContent = '⚠ Error';
          }
          setTimeout(() => { openBtn.textContent = orig; openBtn.disabled = false; }, 2000);
        });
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

// Resolves the correct URL to OPEN (edit) a dependent component, based on its
// real componenttype (see the comment above COMP_TYPE in ui-core.js for the
// official number source this replaced). Async because two of these cases
// need extra Web API round trips that the dependency record alone can't give
// us — this was the actual reason "Abrir" opened the wrong thing every time,
// not a wrong URL template:
//   - type 29 (Workflow / Business Rule / modern Flow, disambiguated by
//     dep._resolvedCategory from resolveDependencyNames): a cloud Flow only
//     exists in the maker portal and needs the environment's GUID, which the
//     OLD code tried to scrape from window.location.pathname — that only
//     ever worked if you happened to already be on a make.powerapps.com
//     /environments/ URL, never from the classic *.dynamics.com form this
//     feature is normally used from. Resolved via api.getEnvironmentId()
//     instead. Classic workflows and business rules share the same classic
//     process editor URL (/sfa/workflow/edit.aspx).
//   - type 60/24 (System Form) and 26 (Saved Query / View): the maker
//     portal's form/view designer URL is solution-scoped and needs the
//     table's logical name, which isn't in the dependency record either — an
//     extra lookup on the form/view row itself (objecttypecode /
//     returnedtypecode) resolves it, same pattern as the "Editar Formulario"
//     / "Editar Vista" buttons elsewhere in this extension.
// TODO(user): validate each branch against a real org — left deliberately
// explicit/commented per-branch instead of collapsed into a lookup table so
// each one can be checked independently.
async function getOpenUrl(orgUrl, typeNum, objectId, dep, api) {
  const cleanId = objectId.replace(/[{}]/g, '');

  if (typeNum === 29) {
    if (dep && dep._resolvedCategory === 5) {
      // Modern (cloud) flow — maker-portal only, no classic web client URL exists.
      try {
        const envId = api && await api.getEnvironmentId();
        if (envId) return `https://make.powerapps.com/environments/${envId}/flows/${cleanId}/details`;
      } catch (_) {}
      return null;
    }
    // Classic workflow (category 0) and Business Rule (category 2) both open
    // in the classic process editor.
    return `${orgUrl}/sfa/workflow/edit.aspx?id=${cleanId}`;
  }

  if (typeNum === 60 || typeNum === 24) {
    if (!api) return null;
    try {
      const [form, envId, solutionId] = await Promise.all([
        api.rawGet(`/api/data/v9.2/systemforms(${cleanId})?$select=objecttypecode`),
        api.getEnvironmentId(),
        api.getDefaultSolutionId(),
      ]);
      if (form && form.objecttypecode && envId && solutionId) {
        return `https://make.powerapps.com/e/${envId}/s/${solutionId}/entity/${form.objecttypecode}/form/edit/${cleanId}`;
      }
    } catch (_) {}
    return null;
  }

  if (typeNum === 26) {
    if (!api) return null;
    try {
      const [view, envId, solutionId] = await Promise.all([
        api.rawGet(`/api/data/v9.2/savedqueries(${cleanId})?$select=returnedtypecode`),
        api.getEnvironmentId(),
        api.getDefaultSolutionId(),
      ]);
      if (view && view.returnedtypecode && envId && solutionId) {
        return `https://make.powerapps.com/e/${envId}/s/${solutionId}/entity/${view.returnedtypecode}/view/edit/${cleanId}`;
      }
    } catch (_) {}
    return null;
  }

  const entityMap = {
    61: 'webresource',
    90: 'plugintype',
    91: 'pluginassembly',
    92: 'sdkmessageprocessingstep',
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
      closeSiblingPanels('dependencyResults', 'pluginChainResult');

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
