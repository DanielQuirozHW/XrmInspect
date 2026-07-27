// XrmInspect — debug-plugins.js
// Standalone plugin assembly resolution debugger

async function debugPluginResolution() {
  const api = window.XrmInspectAPI;
  if (!api) { console.error('[DEBUG] No API'); return; }
  const urlInfo = getSolutionInfoFromUrl();
  if (!urlInfo?.id) { console.error('[DEBUG] No solution ID in URL'); return; }
  const solutionComponents = await api.getAllSolutionComponents(urlInfo.id);
  console.log('[DEBUG] fetched', solutionComponents.length, 'components standalone');
  console.group('[XrmInspect DEBUG] Plugin Resolution');

  const type90 = solutionComponents.filter(c => c.componenttype === 90);
  const type91 = solutionComponents.filter(c => c.componenttype === 91);
  console.log('type91 raw entries:', JSON.stringify(type91));

  const type92 = solutionComponents.filter(c => c.componenttype === 92);
  console.log('type92 raw entries count:', type92.length);
  for (const entry of type92) {
    const id = entry.objectid;
    try {
      const r = await api.rawGet(`/api/data/v9.2/sdkmessageprocessingsteps?$filter=sdkmessageprocessingstepid eq '${id}'&$select=name,sdkmessageprocessingstepid,_plugintypeid_value&$top=1`);
      if (r.value?.[0]) {
        console.log('type92 ID', id, '→ step:', r.value[0].name, '| plugintypeid:', r.value[0]._plugintypeid_value);
        const typeId = r.value[0]._plugintypeid_value;
        if (typeId) {
          const typeR = await api.rawGet(`/api/data/v9.2/plugintypes?$filter=plugintypeid eq '${typeId}'&$select=name,_pluginassemblyid_value&$top=1`);
          const asmId = typeR.value?.[0]?._pluginassemblyid_value;
          if (asmId) {
            const asmR = await api.rawGet(`/api/data/v9.2/pluginassemblies?$filter=pluginassemblyid eq '${asmId}'&$select=name&$top=1`);
            console.log('  → assembly:', asmR.value?.[0]?.name);
          }
        }
      } else {
        console.log('type92 ID', id, '→ no step found');
      }
    } catch(e) { console.log('type92 ID', id, '→ ERROR:', e.message); }
  }

  for (const entry of type91) {
    const id = entry.objectid;
    console.group('Testing ID:', id);
    try {
      const r = await api.rawGet(`/api/data/v9.2/sdkmessageprocessingsteps?$filter=sdkmessageprocessingstepid eq '${id}'&$select=name,sdkmessageprocessingstepid,_plugintypeid_value&$top=1`);
      console.log('As stepId → count:', r.value?.length, 'name:', r.value?.[0]?.name);
    } catch(e) { console.log('As stepId → ERROR:', e.message); }
    try {
      const r = await api.rawGet(`/api/data/v9.2/pluginassemblies?$filter=pluginassemblyid eq '${id}'&$select=name,version&$top=1`);
      console.log('As assemblyId → count:', r.value?.length, 'name:', r.value?.[0]?.name);
    } catch(e) { console.log('As assemblyId → ERROR:', e.message); }
    try {
      const r = await api.rawGet(`/api/data/v9.2/plugintypes?$filter=plugintypeid eq '${id}'&$select=name,_pluginassemblyid_value&$top=1`);
      console.log('As plugintypeId → count:', r.value?.length, 'name:', r.value?.[0]?.name);
    } catch(e) { console.log('As plugintypeId → ERROR:', e.message); }
    console.groupEnd();
  }

  // Simulate checkPluginAssemblies logic
  console.group('[DEBUG] Simulating assembly inclusion check');
  const inSolutionByType90or91debug = new Set([
    ...type90.map(c => c.objectid?.toLowerCase()),
    ...type91.map(c => c.objectid?.toLowerCase()),
  ]);
  const inSolutionByType92debug = new Set(type92.map(c => c.objectid?.toLowerCase()));

  const entityMetadataIds = solutionComponents.filter(c => c.componenttype === 1).map(c => c.objectid);
  const entityDefs = await api.batchGetEntityLogicalNames(entityMetadataIds);
  const entityNames = entityDefs.map(e => e.LogicalName).filter(Boolean);
  console.log('[DEBUG] entityNames:', entityNames);

  const allSteps = await api.getPluginStepsForEntities(entityNames);
  const typeIds = [...new Set(allSteps.map(s => s._plugintypeid_value).filter(Boolean))];
  const types = await api.batchGetPluginTypes(typeIds);
  const typeMap = new Map(types.map(t => [t.plugintypeid, t._pluginassemblyid_value]));

  const assemblyToSteps = new Map();
  allSteps.forEach(step => {
    const assemblyId = typeMap.get(step._plugintypeid_value);
    if (!assemblyId) return;
    if (!assemblyToSteps.has(assemblyId)) assemblyToSteps.set(assemblyId, []);
    if (step.sdkmessageprocessingstepid) {
      const existing = assemblyToSteps.get(assemblyId);
      if (!existing.some(s => s.stepId === step.sdkmessageprocessingstepid))
        existing.push({ name: step.name, statecode: step.statecode, stepId: step.sdkmessageprocessingstepid });
    }
  });

  const EXCLUDED = ['Microsoft.','System.','mscorlib','msdyn_','Dynamics.','msdyncrmWorkflowTools','LAT.WorkflowUtilities','Kaskela'];
  const assemblies = await api.batchGetPluginAssemblies([...assemblyToSteps.keys()]);
  const customAssemblies = assemblies.filter(a => a.name && !EXCLUDED.some(ex => a.name.startsWith(ex)));

  for (const a of customAssemblies) {
    const idLower = a.pluginassemblyid?.toLowerCase();
    const rawSteps = assemblyToSteps.get(a.pluginassemblyid) || [];
    const assemblyExplicit = inSolutionByType90or91debug.has(idLower);
    console.group('[DEBUG] Assembly:', a.name);
    console.log('  assemblyId:', idLower);
    console.log('  inSolution (type90or91):', assemblyExplicit, '→', assemblyExplicit ? '✅ INCLUDED' : '❌ NOT INCLUDED');
    rawSteps.forEach(s => {
      const inSol = inSolutionByType92debug.has(s.stepId?.toLowerCase());
      console.log('  ', inSol ? '✅' : '❌', s.name);
    });
    console.groupEnd();
  }

  console.groupEnd();
  console.groupEnd();
}

function buildDebugPluginsFeature() {
  const c = h('div', {});

  const btn = h('button', { class: 'feature-btn' },
    h('span', { class: 'feature-icon' }, '🔍'),
    h('span', { class: 'feature-text' },
      h('div', { class: 'feature-name' }, 'Debug Plugin Resolution'),
      h('div', { class: 'feature-desc' }, 'Trazar resolución de assemblies tipo-91/92 a consola')
    )
  );

  btn.addEventListener('click', async () => {
    await debugPluginResolution();
  });

  c.appendChild(btn);
  return c;
}
