// XrmInspect — solution-checker.js
// Missing dependency checker for solutions (plugins, web resources, workflow assemblies, business rules)

// ── Helpers ──────────────────────────────────────────────────────────────────

function isDefaultSolution(sol) {
  if (!sol) return false;
  const name     = (sol.uniquename   || '').toLowerCase().trim();
  const friendly = (sol.friendlyname || '').toLowerCase().trim();
  return name === 'default' ||
         name === 'active' ||
         friendly === 'default solution' ||
         friendly === 'active solution' ||
         friendly === 'solución predeterminada' ||
         friendly === 'solución activa';
}

// ── Feature button ────────────────────────────────────────────────────────────

function buildMissingDepsFeature() {
  const c = h('div', {});
  const isLoading = state.missingDepsResult && state.missingDepsResult.loading;

  const btn = h('button', { class: isLoading ? 'feature-btn active' : 'feature-btn' },
    h('span', { class: 'feature-icon' }, '❌'),
    h('span', { class: 'feature-text' },
      h('div', { class: 'feature-name' }, 'Verificar Dependencias Faltantes'),
      h('div', { class: 'feature-desc' }, 'Buscar dependencias no resueltas antes de exportar')
    )
  );

  btn.addEventListener('click', async () => {
    if (isLoading) return;
    await loadMissingDeps();
  });

  c.appendChild(btn);
  if (state.missingDepsResult) c.appendChild(buildMissingDepsResult(state.missingDepsResult));
  return c;
}

// ── Check 1: Custom plugin assemblies for solution entities — entity-based discovery ──

async function checkPluginAssemblies(solutionComponents, sharedData, api) {
  const { entityNames } = sharedData;

  // componenttype 90 = explicit plugin assembly in solution (assemblyId)
  // componenttype 91 = can be plugin assembly ID OR workflow assembly ID
  // componenttype 92 = plugin processing step in solution (stepId, NOT assemblyId)
  const inSolutionByType90or91 = new Set([
    ...solutionComponents.filter(c => c.componenttype === 90).map(c => c.objectid?.toLowerCase()),
    ...solutionComponents.filter(c => c.componenttype === 91).map(c => c.objectid?.toLowerCase()),
  ]);
  const inSolutionByType92 = new Set(
    solutionComponents.filter(c => c.componenttype === 92).map(c => c.objectid?.toLowerCase())
  );

  const EXCLUDED = ['Microsoft.', 'System.', 'mscorlib', 'msdyn_', 'Dynamics.', 'msdyncrmWorkflowTools', 'LAT.WorkflowUtilities', 'Kaskela'];

  if (!entityNames.length) {
    return { missing: [], included: [], ok: true, noEntities: true };
  }

  let allSteps = [];
  try { allSteps = await api.getPluginStepsForEntities(entityNames); } catch (e) {}

  if (!allSteps.length) {
    return { missing: [], included: [], ok: true, noSteps: true };
  }

  const typeIds = [...new Set(allSteps.map(s => s._plugintypeid_value).filter(Boolean))];
  const types = await api.batchGetPluginTypes(typeIds);
  const typeMap = new Map(types.map(t => [t.plugintypeid, t._pluginassemblyid_value]));

  // Build: assemblyId → step names + step IDs + entity names
  const assemblyToSteps    = new Map();
  const assemblyToEntities = new Map();
  allSteps.forEach(step => {
    const typeId = step._plugintypeid_value;
    if (!typeId || !typeMap.has(typeId)) return;
    const assemblyId = typeMap.get(typeId);
    if (!assemblyId) return;
    if (!assemblyToSteps.has(assemblyId))    assemblyToSteps.set(assemblyId, []);
    if (!assemblyToEntities.has(assemblyId)) assemblyToEntities.set(assemblyId, new Set());
    if (step.sdkmessageprocessingstepid) {
      const existing = assemblyToSteps.get(assemblyId);
      if (!existing.some(s => s.stepId === step.sdkmessageprocessingstepid)) {
        existing.push({ name: step.name, statecode: step.statecode, stepId: step.sdkmessageprocessingstepid });
      }
    }
    if (step._entityName) assemblyToEntities.get(assemblyId).add(step._entityName);
  });

  const assemblyIds = [...new Set([...assemblyToSteps.keys()])];
  const assemblies = await api.batchGetPluginAssemblies(assemblyIds);
  const customAssemblies = assemblies.filter(a => a.name && !EXCLUDED.some(ex => a.name.startsWith(ex)));

  const included = [];
  const missing  = [];

  for (const a of customAssemblies) {
    const id      = a.pluginassemblyid;
    const idLower = id?.toLowerCase();
    const rawSteps = assemblyToSteps.get(id) || [];

    // Assembly explicitly in solution via type-90 or type-91 (both store assemblyIds for plugins)
    const assemblyExplicit = inSolutionByType90or91.has(idLower);

    // Steps in solution via type-92 (stepIds)
    const stepsInSolution = rawSteps.some(s =>
      s.stepId && inSolutionByType92.has(s.stepId.toLowerCase())
    );

    // Assembly is included ONLY if its assemblyId is in type-90 or type-91
    const isIncluded = assemblyExplicit;

    const steps = rawSteps.map(s => ({
      ...s,
      isInSolution: inSolutionByType92.has(s.stepId?.toLowerCase()),
    }));

    const info = {
      id, name: a.name, version: a.version || '', modifiedon: a.modifiedon || null,
      assemblyInSolution: isIncluded,
      stepsInSolution,
      steps,
      entities: Array.from(assemblyToEntities.get(id) || []),
    };

    if (isIncluded) included.push(info);
    else missing.push(info);
  }

  return { missing, included, ok: missing.length === 0, noEntities: false, noSteps: false };
}

// ── Check 2: Web resource libraries used in entity forms — entity-based lookup ──

async function checkWebResources(solutionComponents, sharedData, api) {
  const { entityNames } = sharedData;

  const formObjectIds = solutionComponents
    .filter(c => c.componenttype === 26)
    .map(c => c.objectid.toLowerCase());

  const allFetchedForms = [];
  for (const entityName of entityNames) {
    try {
      const data = await api.rawGet(`/api/data/v9.2/systemforms?$filter=objecttypecode eq '${entityName}' and type eq 2&$select=name,formid,ismanaged&$top=50`);
      allFetchedForms.push(...(data.value || []));
    } catch (e) {}
  }

  const unmanagedForms = allFetchedForms.filter(f => f.ismanaged === false);
  const formsToFetch = unmanagedForms.length > 0 ? unmanagedForms : allFetchedForms;
  const fallbackMode = unmanagedForms.length === 0 && allFetchedForms.length > 0;

  const formDetails = [];
  for (const form of formsToFetch) {
    try {
      const detail = await api.rawGet(`/api/data/v9.2/systemforms(${form.formid})?$select=name,formxml`);
      formDetails.push({ formName: form.name, formid: form.formid, formxml: detail.formxml || null });
    } catch (e) {
      formDetails.push({ formName: form.name, formid: form.formid, formxml: null });
    }
  }

  const libToForms = {};
  for (const form of formDetails) {
    if (!form.formxml) continue;
    try {
      const parser = new DOMParser();
      const xmlDoc = parser.parseFromString(form.formxml, 'text/xml');
      xmlDoc.querySelectorAll('Library').forEach(lib => {
        const name = lib.getAttribute('name');
        if (name && !name.includes('/_static/') && !name.includes('ClientGlobalContext')) {
          if (!libToForms[name]) libToForms[name] = [];
          if (!libToForms[name].includes(form.formName)) libToForms[name].push(form.formName);
        }
      });
      xmlDoc.querySelectorAll('Handler').forEach(hdl => {
        const lib = hdl.getAttribute('libraryName');
        if (lib && !lib.includes('/_static/') && !lib.includes('ClientGlobalContext')) {
          if (!libToForms[lib]) libToForms[lib] = [];
          if (!libToForms[lib].includes(form.formName)) libToForms[lib].push(form.formName);
        }
      });
    } catch (e) {}
  }

  const allLibNames = Object.keys(libToForms);
  const wrInSolution = new Set();
  for (const libName of allLibNames) {
    try {
      const data = await api.rawGet(`/api/data/v9.2/webresourceset?$filter=name eq '${libName.replace(/'/g, "''")}'&$select=name,webresourceid&$top=1`);
      if (data.value?.[0]) {
        const wrId = data.value[0].webresourceid?.toLowerCase();
        const inSol = solutionComponents.some(c =>
          (c.componenttype === 61 || c.componenttype === 55) &&
          c.objectid?.toLowerCase() === wrId
        );
        if (inSol) wrInSolution.add(libName);
      }
    } catch(e) {}
  }

  const missing = [];
  for (const [libName, forms] of Object.entries(libToForms)) {
    if (wrInSolution.has(libName)) continue;
    missing.push({ name: libName, usedInForms: forms });
  }

  const formDisplayDetails = formDetails.map(f => ({
    name: f.formName,
    libs: Object.entries(libToForms)
      .filter(([, fms]) => fms.includes(f.formName))
      .map(([lib]) => ({ name: lib, inSolution: wrInSolution.has(lib) })),
  }));

  return {
    missing, formDetails: formDisplayDetails, ok: missing.length === 0,
    formsChecked: formDetails.length, totalForms: formDetails.length,
    fallbackMode,
  };
}

// ── XAML assembly extraction — primary pattern is AssemblyQualifiedName ──

function extractXamlAssemblies(xaml) {
  const refs = new Set();

  for (const m of xaml.matchAll(/AssemblyQualifiedName="([^"]+)"/g)) {
    const parts = m[1].split(',').map(p => p.trim());
    if (parts.length >= 2) refs.add(parts[1]);
  }

  for (const m of xaml.matchAll(/;assembly=([A-Za-z][A-Za-z0-9._]+?)(?:,|\s|")/g)) {
    refs.add(m[1].trim());
  }

  const EXCLUDED = [
    'msdyncrmWorkflowTools', 'LAT.WorkflowUtilities', 'Kaskela',
    'Microsoft.', 'System.', 'mscorlib', 'msdyn_', 'Dynamics.',
    'Microsoft.Xrm', 'Microsoft.Crm', 'System.Activities',
    'System.Runtime', 'System.Collections',
  ];

  return [...refs].filter(r => r && r.length > 2 && !EXCLUDED.some(ex => r.startsWith(ex)));
}

// ── Check 3: Custom assemblies referenced in workflow XAML but missing from solution ──

async function checkWorkflowAssemblies(sharedData) {
  const { workflowsInSolution, solutionAssemblyNames } = sharedData;
  const asmToWorkflows = new Map();
  const workflowDetails = [];

  for (const wf of workflowsInSolution) {
    if (!wf.xaml) {
      workflowDetails.push({ name: wf.name || wf.workflowid, assemblies: [], modifiedon: wf.modifiedon || null, statecode: wf.statecode });
      continue;
    }

    const filteredRefs = extractXamlAssemblies(wf.xaml);
    const wfAsms = [];
    for (const aName of filteredRefs) {
      if (!asmToWorkflows.has(aName)) asmToWorkflows.set(aName, new Set());
      asmToWorkflows.get(aName).add(wf.name || wf.workflowid);
      if (!wfAsms.includes(aName)) wfAsms.push(aName);
    }
    workflowDetails.push({ name: wf.name || wf.workflowid, assemblies: wfAsms, modifiedon: wf.modifiedon || null, statecode: wf.statecode });
  }

  const missing = [];
  for (const [aName, wfNames] of asmToWorkflows) {
    if (!solutionAssemblyNames.has(aName)) missing.push({ assemblyName: aName, usedByWorkflows: Array.from(wfNames) });
  }

  return {
    missing, workflowDetails, ok: missing.length === 0,
    workflowsChecked: workflowsInSolution.length, totalWorkflows: workflowsInSolution.length,
  };
}

// ── Check 4: Business rules for solution entities not included in solution ──

async function checkBusinessRules(sharedData, api) {
  const { entityNames, bizRulesInSolution } = sharedData;
  const entityNameSet = new Set(entityNames);
  const inSolutionIds = new Set(bizRulesInSolution.map(br => br.workflowid));

  let allBRs = [];
  try {
    const data = await api.getBusinessRules();
    allBRs = data.value || [];
  } catch (e) {}

  const uniqueEnvBRs = [...new Map(allBRs.map(br => [br.workflowid, br])).values()];
  const hasPrimaryEntity = uniqueEnvBRs.length > 0 && uniqueEnvBRs[0].primaryentity !== undefined;
  const relevantBRs = (hasPrimaryEntity && entityNameSet.size > 0)
    ? uniqueEnvBRs.filter(br => br.primaryentity && entityNameSet.has(br.primaryentity))
    : uniqueEnvBRs;

  const toItem = br => ({
    name: br.name, entity: br.primaryentity || '?',
    workflowid: br.workflowid, statecode: br.statecode,
    stateName: br.statecode === 1 ? 'Activa' : 'Inactiva',
  });

  const missing  = relevantBRs.filter(br => !inSolutionIds.has(br.workflowid)).map(toItem);
  const verified = relevantBRs.filter(br =>  inSolutionIds.has(br.workflowid)).map(toItem);

  return {
    missing, verified, ok: missing.length === 0,
    entitiesChecked: entityNames.length, totalEntities: entityNames.length,
  };
}

// ── Pre-compute shared data ───────────────────────────────────────────────────

async function buildSharedData(solutionComponents, api) {
  const entityMetadataIds = solutionComponents.filter(c => c.componenttype === 1).map(c => c.objectid);
  const type29Ids         = solutionComponents.filter(c => c.componenttype === 29).map(c => c.objectid);
  const assemblyObjIds    = solutionComponents.filter(c => c.componenttype === 90).map(c => c.objectid);

  const [entityDefs, type29Records, solutionAssemblies] = await Promise.all([
    api.batchGetEntityLogicalNames(entityMetadataIds),
    api.batchGetWorkflowsWithXaml(type29Ids),
    api.batchGetPluginAssemblies(assemblyObjIds),
  ]);

  const entityNames         = entityDefs.map(e => e.LogicalName).filter(Boolean);
  const workflowsInSolution = type29Records.filter(w => w.category === 0);
  const bizRulesInSolution  = type29Records.filter(w => w.category === 2);
  const EXCLUDED = ['Microsoft.', 'System.', 'mscorlib', 'msdyn_', 'Dynamics.', 'msdyncrmWorkflowTools', 'LAT.WorkflowUtilities', 'Kaskela'];
  const solutionAssemblyNames = new Set(
    solutionAssemblies.map(a => a.name).filter(n => n && !EXCLUDED.some(p => n.startsWith(p)))
  );

  return { entityNames, workflowsInSolution, bizRulesInSolution, solutionAssemblyNames };
}

async function loadMissingDeps() {
  closeSiblingPanels('solutionResults', 'missingDepsResult');
  const api = window.XrmInspectAPI;
  if (!api) { state.missingDepsResult = { error: 'Módulo API no cargado.' }; renderSidebar(); return; }

  let solutionId = state.solutionInfo && state.solutionInfo.id;
  let uniqueName = state.solutionInfo && state.solutionInfo.uniquename;

  if (!solutionId) {
    const urlInfo = getSolutionInfoFromUrl();
    if (!urlInfo || !urlInfo.id) {
      state.missingDepsResult = { error: 'No se pudo detectar la solución. Ejecutá "Inspector de Solución" primero, o abrí un registro de solución específico.' };
      renderSidebar();
      return;
    }
    state.missingDepsResult = { loading: true, progress: {} };
    renderSidebar();
    try {
      const sol = await api.getSolutionById(urlInfo.id);
      solutionId = urlInfo.id;
      uniqueName = sol.uniquename;
      state.solutionInfo = { id: solutionId, uniquename: uniqueName, friendlyname: sol.friendlyname };
      if (isDefaultSolution(sol)) {
        state.missingDepsResult = { defaultSolution: true };
        renderSidebar();
        return;
      }
    } catch (err) {
      state.missingDepsResult = { error: 'No se pudo cargar el registro de solución: ' + err.message };
      renderSidebar();
      return;
    }
  }

  if (state.solutionInfo && isDefaultSolution(state.solutionInfo)) {
    state.missingDepsResult = { defaultSolution: true };
    renderSidebar();
    return;
  }

  state.missingDepsResult = {
    loading: true,
    uniquename: uniqueName,
    progress: { plugins: 'running', webResources: 'running', workflowAssemblies: 'running', businessRules: 'running' },
  };
  renderSidebar();

  let solutionComponents;
  try {
    solutionComponents = await api.getAllSolutionComponents(solutionId);
    state.solutionComponents = solutionComponents;
  } catch (err) {
    state.missingDepsResult = { error: 'No se pudieron cargar los componentes de la solución: ' + err.message };
    renderSidebar();
    return;
  }

  let sharedData = { entityNames: [], workflowsInSolution: [], bizRulesInSolution: [], solutionAssemblyNames: new Set() };
  try { sharedData = await buildSharedData(solutionComponents, api); } catch (_) {}

  const track = (key, promise) => promise.then(r => {
    if (state.missingDepsResult.progress) state.missingDepsResult.progress[key] = 'done';
    renderSidebar();
    return r;
  });

  const [r1, r2, r3, r4] = await Promise.allSettled([
    track('plugins',            checkPluginAssemblies(solutionComponents, sharedData, api)),
    track('webResources',       checkWebResources(solutionComponents, sharedData, api)),
    track('workflowAssemblies', checkWorkflowAssemblies(sharedData)),
    track('businessRules',      checkBusinessRules(sharedData, api)),
  ]);

  const toResult = r => r.status === 'fulfilled' ? r.value : { error: r.reason?.message || 'Error desconocido' };

  state.missingDepsResult = {
    uniquename: uniqueName,
    checks: {
      plugins:           toResult(r1),
      webResources:      toResult(r2),
      workflowAssemblies:toResult(r3),
      businessRules:     toResult(r4),
    },
  };
  renderSidebar();
}


function buildMissingDepsResult(result) {
  const panel = h('div', { class: 'result-panel visible' });
  panel.appendChild(resultCloseButton(() => { state.missingDepsResult = null; renderSidebar(); }));
  if (result.defaultSolution){ panel.appendChild(buildDefaultSolutionWarning()); return panel; }
  if (result.error)          { panel.appendChild(h('div', { class: 'error-box' }, '⚠ ' + result.error)); return panel; }

  panel.appendChild(h('div', { class: 'result-title' }, `Verificar Dependencias — ${result.uniquename || ''}`));

  if (result.loading) {
    const CHECKS = [
      { key: 'plugins',            label: 'Plugin Steps y Assemblies' },
      { key: 'webResources',       label: 'Web Resources en Formularios' },
      { key: 'workflowAssemblies', label: 'Assemblies en Workflows' },
      { key: 'businessRules',      label: 'Reglas de Negocio' },
    ];
    const prog = result.progress || {};
    CHECKS.forEach(({ key, label }) => {
      const done = prog[key] === 'done';
      panel.appendChild(h('div', { style: 'display:flex;align-items:center;gap:8px;padding:4px 0;font-size:12px;color:#94a3b8;' },
        h('span', {}, done ? '✅' : '⏳'),
        h('span', {}, `Verificando ${label}…`)
      ));
    });
    return panel;
  }

  const checks = result.checks || {};
  const DEFS = [
    { key: 'plugins',            label: 'Plugin Assemblies',   icon: '🔌' },
    { key: 'webResources',       label: 'Web Resources',       icon: '🌐' },
    { key: 'workflowAssemblies', label: 'Workflow Assemblies', icon: '🔁' },
    { key: 'businessRules',      label: 'Reglas de Negocio',   icon: '📜' },
  ];

  const summaryEl = h('div', { style: 'display:flex;flex-direction:column;gap:4px;padding:8px 10px;background:#1e2235;border-radius:6px;border:1px solid #2d3142;margin-bottom:10px;' });
  DEFS.forEach(({ key, label }) => {
    const c = checks[key];
    if (!c) return;
    const count = c.error ? null : (c.missing ? c.missing.length : 0);
    const status = c.error ? '⚠' : count > 0 ? '❌' : '✅';
    const detail = c.error ? 'No se pudo verificar' : count > 0 ? `${count} faltante${count !== 1 ? 's' : ''}` : 'OK';
    const detailColor = c.error ? '#fb923c' : count > 0 ? '#f87171' : '#4ade80';
    summaryEl.appendChild(h('div', { style: 'display:flex;justify-content:space-between;align-items:center;font-size:12px;' },
      h('span', { style: 'color:#94a3b8;' }, `${status} ${label}:`),
      h('span', { style: `font-weight:600;color:${detailColor};` }, detail)
    ));
  });
  panel.appendChild(summaryEl);

  DEFS.forEach(({ key }) => {
    const c = checks[key];
    if (!c) return;
    if (key === 'plugins')                 panel.appendChild(buildPluginCheckDetail(c));
    else if (key === 'webResources')       panel.appendChild(buildWebResourceCheckDetail(c));
    else if (key === 'workflowAssemblies') panel.appendChild(buildWfAssemblyCheckDetail(c));
    else if (key === 'businessRules')      panel.appendChild(buildBizRuleCheckDetail(c));
  });

  return panel;
}

function buildPluginCheckDetail(c) {
  const sec = h('div', { class: 'missing-group' });
  sec.appendChild(h('span', { class: 'missing-group-label' }, '🔌 Plugin Assemblies'));
  if (c.error) { sec.appendChild(h('div', { class: 'error-box', style: 'margin:4px 0;' }, '⚠ No se pudo verificar: ' + c.error)); return sec; }

  const included = c.included || [];
  const missing  = c.missing  || [];
  const total = included.length + missing.length;

  if (total === 0) {
    const msg = c.noEntities ? 'ℹ No hay entidades en la solución' : 'ℹ No se encontraron assemblies custom para las entidades de esta solución';
    sec.appendChild(h('div', { class: 'dep-empty' }, msg));
    return sec;
  }

  const copyBtn = h('button', { class: 'feature-btn', style: 'margin:4px 0 8px;font-size:11px;padding:4px 8px;' }, '📋 Copiar resumen');
  copyBtn.addEventListener('click', () => {
    const lines = ['Plugin Assemblies'];
    [...included, ...missing].forEach(a => {
      const isInc = included.includes(a);
      const modStr = a.modifiedon ? ` [mod: ${a.modifiedon.slice(0, 10)}]` : '';
      lines.push(`${isInc ? '✅' : '❌'} ${a.name}${a.version ? ' (v' + a.version + ')' : ''}${modStr} — ${isInc ? 'incluido' : 'NO incluido'}`);
      if (a.steps && a.steps.length) {
        lines.push('  Steps:');
        a.steps.forEach(s => {
          lines.push(`  ${s.isInSolution ? '✅' : '❌'} ${s.name || '(unnamed)'} (${s.statecode === 0 ? 'activo' : 'inactivo'})`);
        });
      }
    });
    navigator.clipboard.writeText(lines.join('\n')).catch(() => {});
  });
  sec.appendChild(copyBtn);

  const renderAssembly = (a, isIncluded) => {
    const borderCol   = isIncluded ? '#166534' : '#991b1b';
    const headerColor = isIncluded ? '#22c55e' : '#ef4444';
    const icon        = isIncluded ? '✅' : '❌';
    const statusText  = isIncluded ? 'incluido en solución' : 'NO incluido en solución';
    const modStr = a.modifiedon ? a.modifiedon.slice(0, 10) : '';

    const block = h('div', { style: `padding:4px 8px;border-left:2px solid ${borderCol};margin:3px 0;` });

    const nameEl = h('span', {}, `${icon} (Assembly) ${a.name}${a.version ? ' (v' + a.version + ')' : ''}`);
    const dateEl = modStr ? h('span', { style: 'font-size:10px;color:#64748b;font-weight:400;' }, modStr) : null;
    const headerRow = h('div', { style: `font-size:12px;font-weight:600;color:${headerColor};display:flex;justify-content:space-between;align-items:center;` }, nameEl);
    if (dateEl) headerRow.appendChild(dateEl);
    block.appendChild(headerRow);
    block.appendChild(h('div', { style: 'font-size:11px;color:#94a3b8;margin-top:1px;' }, statusText));

    if (a.steps && a.steps.length) {
      const stepsDiv = h('div', { style: 'margin-top:4px;' });
      a.steps.forEach(s => {
        const stepOk = s.isInSolution;
        const stepColor = stepOk ? '#22c55e' : '#ef4444';
        const inactiveTag = s.statecode !== 0 ? h('span', { style: 'color:#64748b;font-size:10px;' }, ' (inactivo)') : null;
        const stepRow = h('div', { style: `font-size:11px;color:${stepColor};padding:1px 0 1px 8px;` },
          `${stepOk ? '✅' : '❌'} (Step) ${s.name || '(unnamed)'}`
        );
        if (inactiveTag) stepRow.appendChild(inactiveTag);
        stepsDiv.appendChild(stepRow);
      });
      block.appendChild(stepsDiv);
    }

    sec.appendChild(block);
  };

  included.forEach(a => renderAssembly(a, true));
  missing.forEach(a  => renderAssembly(a, false));
  return sec;
}

function buildWebResourceCheckDetail(c) {
  const sec = h('div', { class: 'missing-group' });
  sec.appendChild(h('span', { class: 'missing-group-label' }, '🌐 Web Resources en Formularios'));
  if (c.error) { sec.appendChild(h('div', { class: 'error-box', style: 'margin:4px 0;' }, '⚠ No se pudo verificar: ' + c.error)); return sec; }

  const formDetails = c.formDetails || [];

  const statusRow = h('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;gap:6px;' });
  if (!c.missing || !c.missing.length) {
    statusRow.appendChild(h('span', { style: 'font-size:11px;color:#22c55e;' }, '✅ Todos los web resources están incluidos'));
  } else {
    statusRow.appendChild(h('span', { style: 'font-size:11px;color:#ef4444;' },
      `❌ ${c.missing.length} web resource${c.missing.length !== 1 ? 's' : ''} faltante${c.missing.length !== 1 ? 's' : ''}`
    ));
  }
  if (formDetails.length) {
    const copyBtn = h('button', { class: 'feature-btn', style: 'font-size:11px;padding:3px 7px;flex-shrink:0;' }, '📋 Copiar resumen');
    copyBtn.addEventListener('click', () => {
      const lines = ['Web Resources en Formularios'];
      if (c.fallbackMode) lines.push('⚠ Modo fallback: sin coincidencia de IDs de solución');
      if (c.missing && c.missing.length) {
        lines.push('--- Faltantes ---');
        c.missing.forEach(wr => lines.push(`❌ ${wr.name}  (en: ${wr.usedInForms.join(', ')})`));
      }
      lines.push('--- Formularios ---');
      formDetails.forEach(f => {
        lines.push(f.name);
        (f.libs || []).forEach(l => lines.push(`  ${l.inSolution ? '✅' : '❌'} ${l.name}`));
      });
      navigator.clipboard.writeText(lines.join('\n')).catch(() => {});
    });
    statusRow.appendChild(copyBtn);
  }
  sec.appendChild(statusRow);

  if (c.fallbackMode) {
    sec.appendChild(h('div', { class: 'warn-box', style: 'margin:4px 0 6px;font-size:11px;' },
      '⚠ No se pudieron resolver los formularios de la solución. Mostrando todos los formularios de las entidades como referencia.'
    ));
  }

  if (!formDetails.length) {
    sec.appendChild(h('div', { class: 'dep-empty' }, '(sin formularios)'));
    return sec;
  }

  formDetails.forEach(f => {
    const libs = f.libs || [];
    const hasMissing = libs.some(l => !l.inSolution);
    const statusIcon = hasMissing ? '❌' : libs.length ? '✅' : '➖';
    const chevron = h('span', { style: 'margin-right:5px;font-size:10px;display:inline-block;transition:transform 0.15s;' }, '▶');
    const formHeader = h('div', { style: 'display:flex;align-items:center;cursor:pointer;padding:3px 6px;margin-top:2px;border-radius:4px;background:#1e2535;user-select:none;' },
      chevron,
      h('span', { style: 'font-size:11px;font-weight:500;color:#94a3b8;flex:1;' }, `${statusIcon} ${f.name}`),
      h('span', { style: 'font-size:10px;color:#64748b;flex-shrink:0;' }, `${libs.length} recurso${libs.length !== 1 ? 's' : ''}`)
    );
    const formContent = h('div', { style: 'display:none;padding:2px 4px 6px 20px;' });

    if (!libs.length) {
      formContent.appendChild(h('div', { style: 'font-size:11px;color:#64748b;' }, '(sin librerías JS)'));
    } else {
      libs.forEach(l => {
        const color = l.inSolution ? '#22c55e' : '#ef4444';
        formContent.appendChild(h('div', { style: `font-size:11px;color:${color};padding:1px 0;word-break:break-all;` },
          `${l.inSolution ? '✅' : '❌'} ${l.name}`
        ));
      });
    }

    formHeader.addEventListener('click', () => {
      const isOpen = formContent.style.display !== 'none';
      formContent.style.display = isOpen ? 'none' : 'block';
      chevron.textContent = isOpen ? '▶' : '▼';
    });

    sec.appendChild(formHeader);
    sec.appendChild(formContent);
  });

  return sec;
}

function buildWfAssemblyCheckDetail(c) {
  const sec = h('div', { class: 'missing-group' });
  sec.appendChild(h('span', { class: 'missing-group-label' }, `🔁 Workflows en la solución (${c.workflowsChecked || 0})`));
  if (c.error) { sec.appendChild(h('div', { class: 'error-box', style: 'margin:4px 0;' }, '⚠ No se pudo verificar: ' + c.error)); return sec; }

  const workflowDetails = c.workflowDetails || [];

  if (workflowDetails.length) {
    const copyBtn = h('button', { class: 'feature-btn', style: 'margin:4px 0 8px;font-size:11px;padding:4px 8px;' }, '📋 Copiar resumen');
    copyBtn.addEventListener('click', () => {
      const lines = [`Workflows en la solución (${c.workflowsChecked || 0})`];
      if (c.missing && c.missing.length) {
        lines.push('--- Assemblies faltantes ---');
        c.missing.forEach(a => {
          lines.push(`❌ ${a.assemblyName}`);
          lines.push(`   Usado por: ${Array.from(a.usedByWorkflows).join(', ')}`);
        });
      }
      lines.push('--- Workflows ---');
      workflowDetails.forEach(wf => {
        const modStr = wf.modifiedon ? ` [mod: ${wf.modifiedon.slice(0, 10)}]` : '';
        const asmStr = wf.assemblies && wf.assemblies.length ? wf.assemblies.join(', ') : '(sin assemblies custom)';
        lines.push(`✓ ${wf.name}${modStr} → ${asmStr}`);
      });
      navigator.clipboard.writeText(lines.join('\n')).catch(() => {});
    });
    sec.appendChild(copyBtn);
  }

  if (c.missing && c.missing.length) {
    c.missing.forEach(a => {
      sec.appendChild(h('div', { class: 'missing-item' },
        h('div', { class: 'missing-item-name' }, `❌ Assembly faltante en Workflow: ${a.assemblyName}`),
        h('div', { class: 'missing-item-detail' }, `Usado por: ${Array.from(a.usedByWorkflows).join(', ')}`)
      ));
    });
  } else {
    sec.appendChild(h('div', { class: 'dep-empty' }, '✅ Todos los assemblies de workflows están incluidos'));
  }

  sec.appendChild(h('div', { style: 'font-size:11px;color:#64748b;margin:6px 0 2px;font-weight:500;' }, `Workflows verificados (${workflowDetails.length}):`));
  if (!workflowDetails.length) {
    sec.appendChild(h('div', { class: 'dep-empty' }, '(sin workflows)'));
  } else {
    workflowDetails.forEach(wf => {
      const asmStr = wf.assemblies && wf.assemblies.length ? wf.assemblies.join(', ') : '(sin assemblies custom)';
      const modStr = wf.modifiedon ? wf.modifiedon.slice(0, 10) : '';
      const isActive = wf.statecode === 1;
      const statusColor = isActive ? '#4ade80' : '#64748b';
      const nameRow = h('div', { style: `font-size:11px;color:${statusColor};padding:1px 8px 0;display:flex;justify-content:space-between;align-items:baseline;` },
        h('span', {}, `✓ ${wf.name}`),
        modStr ? h('span', { style: 'color:#475569;font-size:10px;' }, modStr) : null
      );
      sec.appendChild(nameRow);
      sec.appendChild(h('div', { style: 'font-size:10px;color:#a5b4fc;padding:0 8px 3px 16px;' }, asmStr));
    });
  }
  return sec;
}

function buildBizRuleCheckDetail(c) {
  const sec = h('div', { class: 'missing-group' });
  sec.appendChild(h('span', { class: 'missing-group-label' }, '📜 Reglas de Negocio'));
  if (c.error) { sec.appendChild(h('div', { class: 'error-box', style: 'margin:4px 0;' }, '⚠ No se pudo verificar: ' + c.error)); return sec; }
  if (c.missing && c.missing.length) {
    c.missing.forEach(br => {
      sec.appendChild(h('div', { class: 'missing-item' },
        h('div', { class: 'missing-item-name' }, `❌ Regla faltante: ${br.name}`),
        h('div', { class: 'missing-item-detail' }, `Entidad: ${br.entity}${br.stateName ? ' — ' + br.stateName : ''}`)
      ));
    });
  } else {
    sec.appendChild(h('div', { class: 'dep-empty' }, '✅ Todas las reglas de negocio están incluidas'));
  }
  const verified = c.verified || [];
  sec.appendChild(h('div', { style: 'font-size:11px;color:#64748b;margin:6px 0 2px;font-weight:500;' }, `Reglas verificadas (${verified.length}):`));
  if (!verified.length) {
    sec.appendChild(h('div', { class: 'dep-empty' }, '(ninguna encontrada para las entidades de esta solución)'));
  } else {
    verified.forEach(br => {
      const isActive = br.statecode === 1;
      const color = isActive ? '#4ade80' : '#94a3b8';
      sec.appendChild(h('div', { style: `font-size:11px;color:${color};padding:1px 8px;` },
        `✓ ${br.name}`,
        br.entity && br.entity !== '?' ? h('span', { style: 'color:#64748b;' }, ` (${br.entity})`) : null,
        h('span', { style: 'color:#475569;' }, ` — ${br.stateName || (isActive ? 'Activa' : 'Inactiva')}`)
      ));
    });
  }
  return sec;
}