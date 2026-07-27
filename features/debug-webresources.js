// XrmInspect — debug-webresources.js
// Standalone web resource form-ID resolution debugger

async function debugWebResources() {
  const api = window.XrmInspectAPI;
  if (!api) { console.error('[DEBUG] No API'); return; }
  const urlInfo = getSolutionInfoFromUrl();
  if (!urlInfo?.id) { console.error('[DEBUG] No solution ID in URL'); console.groupEnd(); return; }

  const solutionComponents = await api.getAllSolutionComponents(urlInfo.id);
  console.log('[DEBUG] fetched', solutionComponents.length, 'components standalone');

  console.group('[XrmInspect DEBUG] Web Resource Form Resolution');

  // type-26 = forms in solution
  const type26 = solutionComponents.filter(c => c.componenttype === 26);
  const formObjectIds = type26.map(c => c.objectid);
  console.log('[DEBUG] type-26 form objectids (', type26.length, '):', formObjectIds);

  // Get entity names from type-1 components
  const entityMetadataIds = solutionComponents.filter(c => c.componenttype === 1).map(c => c.objectid);
  const entityDefs = await api.batchGetEntityLogicalNames(entityMetadataIds);
  const entityNames = entityDefs.map(e => e.LogicalName).filter(Boolean);
  console.log('[DEBUG] entityNames:', entityNames);

  // Fetch ALL forms for solution entities with full ID fields
  console.group('[DEBUG] All forms for solution entities');
  const allForms = [];
  for (const entityName of entityNames) {
    try {
      const data = await api.rawGet(`/api/data/v9.2/systemforms?$filter=objecttypecode eq '${entityName}' and type eq 2&$select=name,formid,formidunique,ismanaged&$top=50`);
      const forms = data.value || [];
      console.log('entity', entityName, '→', forms.length, 'forms:');
      forms.forEach(f => {
        console.log(' ', f.name,
          '| formid:', f.formid,
          '| formidunique:', f.formidunique,
          '| ismanaged:', f.ismanaged
        );
      });
      allForms.push(...forms);
    } catch(e) {
      console.log('entity', entityName, '→ ERROR:', e.message);
    }
  }
  console.groupEnd();

  // For each type-26 objectid, try every resolution method
  console.group('[DEBUG] Resolving type-26 objectids');
  for (const entry of type26) {
    const id = entry.objectid;
    console.group('objectid:', id);

    // Try 1: match against formid
    const byFormid = allForms.filter(f => f.formid?.toLowerCase() === id.toLowerCase());
    console.log('match by formid:', byFormid.length, byFormid.map(f => f.name));

    // Try 2: match against formidunique
    const byFormidunique = allForms.filter(f => f.formidunique?.toLowerCase() === id.toLowerCase());
    console.log('match by formidunique:', byFormidunique.length, byFormidunique.map(f => f.name));

    // Try 3: fetch form directly by primary key
    try {
      const direct = await api.rawGet(`/api/data/v9.2/systemforms(${id})?$select=name,formid,formidunique,ismanaged`);
      console.log('direct PK fetch → name:', direct.name, '| formid:', direct.formid, '| formidunique:', direct.formidunique, '| ismanaged:', direct.ismanaged);
    } catch(e) {
      console.log('direct PK fetch → NOT FOUND or ERROR:', e.message);
    }

    console.groupEnd();
  }
  console.groupEnd();

  // Side-by-side comparison: type-26 objectids vs all available form IDs
  console.group('[DEBUG] Side-by-side comparison');
  console.log('[DEBUG] type-26 objectids to match:', formObjectIds);
  allForms.forEach(f => {
    console.log('[DEBUG] form', f.name, '| formid:', f.formid, '| formidunique:', f.formidunique, '| ismanaged:', f.ismanaged);
  });
  console.groupEnd();

  console.group('[DEBUG] Alternative: fetch forms via solution uniquename');

  // Get solution uniquename
  const solR = await api.rawGet(`/api/data/v9.2/solutions?$filter=solutionid eq '${urlInfo.id}'&$select=uniquename&$top=1`);
  const uniquename = solR.value?.[0]?.uniquename;
  console.log('[DEBUG] solution uniquename:', uniquename);

  if (uniquename) {
    // Try fetching forms directly filtered by solution
    for (const entityName of entityNames) {
      try {
        const r = await api.rawGet(`/api/data/v9.2/systemforms?$filter=objecttypecode eq '${entityName}' and type eq 2&$select=name,formid,formidunique,ismanaged,overwritetime&$top=50&$orderby=overwritetime desc`);
        console.log(`[DEBUG] ${entityName} forms with overwritetime:`);
        r.value?.forEach(f => console.log(`  ${f.name} | formid: ${f.formid} | ismanaged: ${f.ismanaged} | overwritetime: ${f.overwritetime}`));
      } catch(e) {}
    }

    // Also try fetching via RetrieveFormXml or solution components endpoint with expand
    try {
      const r = await api.rawGet(`/api/data/v9.2/solutioncomponents?$filter=_solutionid_value eq '${urlInfo.id}' and componenttype eq 26&$select=objectid,rootcomponentbehavior&$top=50`);
      console.log('[DEBUG] type-26 via solutioncomponents endpoint:', r.value?.map(c => c.objectid));
    } catch(e) { console.log('[DEBUG] solutioncomponents direct query error:', e.message); }
  }

  console.groupEnd();

  console.groupEnd();
}

function buildDebugWebResourcesFeature() {
  const c = h('div', {});

  const btn = h('button', { class: 'feature-btn' },
    h('span', { class: 'feature-icon' }, '🌐'),
    h('span', { class: 'feature-text' },
      h('div', { class: 'feature-name' }, 'Debug Web Resources'),
      h('div', { class: 'feature-desc' }, 'Trazar resolución de formularios tipo-26 a consola')
    )
  );

  btn.addEventListener('click', async () => {
    await debugWebResources();
  });

  c.appendChild(btn);
  return c;
}
