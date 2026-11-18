// XrmInspect — Dataverse Web API Module
// Runs in content-script isolated world. Uses session cookies for auth.
// All functions are exposed on window.XrmInspectAPI for content.js to call.

(function () {
  'use strict';

  // ── Org URL Detection ───────────────────────────────────────────────────────

  // Overridden by content.js when on make.powerapps.com via Xrm.Utility.getGlobalContext().getClientUrl()
  let _orgUrlOverride = null;

  function setOrgBaseUrl(url) {
    _orgUrlOverride = url;
  }

  function getOrgUrl() {
    if (_orgUrlOverride) return _orgUrlOverride;
    const { protocol, host } = window.location;
    return `${protocol}//${host}`;
  }

  // ── Base Fetch ───────────────────────────────────────────────────────────────

  async function apiGet(path) {
    const base = getOrgUrl();
    let res;
    try {
      res = await fetch(`${base}${path}`, {
        method: 'GET',
        credentials: 'include',
        headers: {
          'Accept': 'application/json',
          'OData-MaxVersion': '4.0',
          'OData-Version': '4.0',
        },
      });
    } catch (err) {
      throw new Error('Network error — are you on a Dynamics page? ' + err.message);
    }
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new Error('Session may have expired — please refresh the Dynamics page and try again.');
      }
      if (res.status === 404) {
        throw new Error('Component not found (404). It may have been deleted or the URL is incorrect.');
      }
      let detail = '';
      try { detail = (await res.json()).error?.message || ''; } catch (_) {}
      throw new Error(`API ${res.status}: ${detail || res.statusText}`);
    }
    return res.json();
  }

  // ── Field Dependency Explorer ────────────────────────────────────────────────

  // Step 1 — get the attribute's MetadataId
  async function getAttributeMetadata(entityName, fieldName) {
    const path = `/api/data/v9.2/EntityDefinitions(LogicalName='${entityName}')/Attributes(LogicalName='${fieldName}')?$select=MetadataId,LogicalName,DisplayName,AttributeTypeName,CreatedOn,ModifiedOn`;
    return apiGet(path);
  }

  // Step 2 — get all solution components that depend on this attribute
  async function getFieldDependencies(metadataId) {
    // ComponentType=2 means Attribute
    const path = `/api/data/v9.2/RetrieveDependenciesForDelete(ComponentType=2,ObjectId=${metadataId})`;
    return apiGet(path);
  }

  // Phase 5: Fetch entity MetadataId — used to build Open Entity navigation link
  async function getEntityMetadataId(entityLogicalName) {
    const path = `/api/data/v9.2/EntityDefinitions(LogicalName='${entityLogicalName}')?$select=MetadataId`;
    return apiGet(path);
  }

  // ── Plugin Execution Chain ───────────────────────────────────────────────────

  // Fetch plugin steps registered on a given entity, grouped by stage
  async function getPluginSteps(entityName) {
    // First get sdkmessagefilter IDs for this entity (separate query to avoid join filter issues)
    const filterPath = `/api/data/v9.2/sdkmessagefilters?$filter=primaryobjecttypecode eq '${entityName}'&$select=sdkmessagefilterid,sdkmessageid`;
    const filtersData = await apiGet(filterPath);
    const filterIds = (filtersData.value || []).map(f => f.sdkmessagefilterid);
    if (!filterIds.length) return { value: [], warnings: [] };

    // Batch: fetch steps for each filter (up to 5 at a time to avoid URL length limits)
    const batchSize = 5;
    const allSteps = [];
    const warnings = [];
    for (let i = 0; i < filterIds.length; i += batchSize) {
      const chunk = filterIds.slice(i, i + batchSize);
      const filterExpr = chunk.map(id => `_sdkmessagefilterid_value eq ${id}`).join(' or ');
      const stepsPath = `/api/data/v9.2/sdkmessageprocessingsteps?$filter=(${filterExpr}) and statecode eq 0&$select=name,rank,stage,mode,asyncautodelete,filteringattributes,description,_plugintypeid_value,_sdkmessageid_value&$expand=plugintypeid($select=name,assemblyname),sdkmessageid($select=name)&$top=100&$orderby=stage,rank`;
      try {
        const data = await apiGet(stepsPath);
        allSteps.push(...(data.value || []));
      } catch (err) {
        warnings.push(`Batch ${Math.floor(i / batchSize) + 1} failed: ${err.message}`);
      }
    }
    return { value: allSteps, warnings };
  }

  // ── Solution Inspector ───────────────────────────────────────────────────────

  // Get solution record by GUID to retrieve unique name
  async function getSolutionById(solutionId) {
    const path = `/api/data/v9.2/solutions(${solutionId})?$select=solutionid,uniquename,friendlyname,version,ismanaged`;
    return apiGet(path);
  }

  // Get solution components using the solutioncomponents entity (broadly compatible).
  // solutionId must be the solution GUID (not unique name).
  async function getSolutionComponents(solutionId) {
    const filter = encodeURIComponent(`_solutionid_value eq ${solutionId}`);
    const path = `/api/data/v9.2/solutioncomponents?$filter=${filter}&$select=componenttype,objectid,rootcomponentbehavior,ismetadata&$top=2000`;
    return apiGet(path);
  }

  // ── Missing Dependency Checks — targeted helpers ─────────────────────────────

  // Returns array of objectid strings for solution components of a given type.
  async function getSolutionComponentIds(solutionId, componentType) {
    const filter = encodeURIComponent(`_solutionid_value eq ${solutionId} and componenttype eq ${componentType}`);
    const data = await apiGet(`/api/data/v9.2/solutioncomponents?$filter=${filter}&$select=objectid&$top=2000`);
    return (data.value || []).map(c => c.objectid);
  }

  // Fetch ALL solution components with pagination support (handles @odata.nextLink).
  async function getAllSolutionComponents(solutionId) {
    const base = getOrgUrl();
    const all = [];
    let path = `/api/data/v9.2/solutioncomponents?$filter=${encodeURIComponent(`_solutionid_value eq '${solutionId}'`)}&$select=objectid,componenttype,rootcomponentbehavior&$top=5000`;
    while (path) {
      const data = await apiGet(path);
      all.push(...(data.value || []));
      const nextLink = data['@odata.nextLink'] || null;
      path = nextLink ? (nextLink.startsWith(base) ? nextLink.slice(base.length) : null) : null;
    }
    return all;
  }

  // Filter-based single-record helper (avoids 404 on missing records).
  async function _firstOrNull(path) {
    const d = await apiGet(path);
    return (d.value && d.value.length > 0) ? d.value[0] : null;
  }

  async function getPluginStepById(id) {
    return _firstOrNull(`/api/data/v9.2/sdkmessageprocessingsteps?$filter=sdkmessageprocessingstepid eq ${id}&$select=name,_plugintypeid_value`);
  }

  async function getPluginTypeById(id) {
    return _firstOrNull(`/api/data/v9.2/plugintypes?$filter=plugintypeid eq ${id}&$select=name,_pluginassemblyid_value`);
  }

  async function getPluginAssemblyById(id) {
    return _firstOrNull(`/api/data/v9.2/pluginassemblies?$filter=pluginassemblyid eq ${id}&$select=name,version`);
  }

  async function getSystemFormXml(id) {
    try { return await apiGet(`/api/data/v9.2/systemforms(${id})?$select=name,formxml`); } catch (_) { return null; }
  }

  // Fetch all attribute metadata for an entity
  async function getEntityAttributes(entityName) {
    const url = `/api/data/v9.2/EntityDefinitions(LogicalName='${entityName}')/Attributes?$select=LogicalName,DisplayName,AttributeTypeName,RequiredLevel,IsValidForCreate,IsValidForUpdate,IsValidForRead,IsCustomAttribute,SchemaName,SourceType,CreatedOn&$orderby=LogicalName&$top=500`;
    return apiGet(url);
  }

  // Fetch specific field values for a single record, with FormattedValue
  // annotations so lookups/optionsets/statuscode come back as readable labels
  // instead of raw GUIDs/numbers. Used to fill in fields that Xrm.Page.data.entity
  // .attributes omits because they aren't bound to a control on the current form
  // (e.g. statuscode/statecode or custom fields not placed on this particular form).
  async function getRecordFieldValues(entitySetName, recordId, fieldNames) {
    const base = getOrgUrl();
    const url = `${base}/api/data/v9.2/${entitySetName}(${recordId})?$select=${fieldNames.join(',')}`;
    let res;
    try {
      res = await fetch(url, {
        method: 'GET',
        credentials: 'include',
        headers: {
          'Accept': 'application/json',
          'OData-MaxVersion': '4.0',
          'OData-Version': '4.0',
          'Prefer': 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"',
        },
      });
    } catch (err) {
      throw new Error('Network error — are you on a Dynamics page? ' + err.message);
    }
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.json()).error?.message || ''; } catch (_) {}
      throw new Error(`API ${res.status}: ${detail || res.statusText}`);
    }
    return res.json();
  }

  // Fetch StateAttributeMetadata and StatusAttributeMetadata option sets for an entity.
  // OptionSet.Options is a nested collection — needs $expand, not just $select,
  // same requirement as getPicklistOptions below (without it, Options comes back empty).
  async function getStateStatusOptions(entityName) {
    const [stateRes, statusRes] = await Promise.allSettled([
      apiGet(`/api/data/v9.2/EntityDefinitions(LogicalName='${entityName}')/Attributes/Microsoft.Dynamics.CRM.StateAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=Options)`),
      apiGet(`/api/data/v9.2/EntityDefinitions(LogicalName='${entityName}')/Attributes/Microsoft.Dynamics.CRM.StatusAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=Options)`),
    ]);
    return {
      stateOptions:  stateRes.status  === 'fulfilled' ? (stateRes.value.value  || []) : [],
      statusOptions: statusRes.status === 'fulfilled' ? (statusRes.value.value || []) : [],
    };
  }

  // Fetch PicklistAttributeMetadata and MultiSelectPicklistAttributeMetadata option sets, combined by LogicalName
  async function getPicklistOptions(entityName) {
    const [pickRes, multiRes] = await Promise.allSettled([
      apiGet(`/api/data/v9.2/EntityDefinitions(LogicalName='${entityName}')/Attributes/Microsoft.Dynamics.CRM.PicklistAttributeMetadata?$select=LogicalName,OptionSet&$expand=OptionSet($select=Options)&$top=200`),
      apiGet(`/api/data/v9.2/EntityDefinitions(LogicalName='${entityName}')/Attributes/Microsoft.Dynamics.CRM.MultiSelectPicklistAttributeMetadata?$select=LogicalName,OptionSet&$expand=OptionSet($select=Options)&$top=200`),
    ]);
    const combined = {};
    for (const res of [pickRes, multiRes]) {
      if (res.status === 'fulfilled') {
        (res.value.value || []).forEach(attr => {
          if (attr.LogicalName && attr.OptionSet && attr.OptionSet.Options) {
            combined[attr.LogicalName] = attr.OptionSet.Options;
          }
        });
      }
    }
    return combined;
  }

  // Resolve a system form by solution component objectid; tries 4 methods in sequence.
  async function getSystemFormByObjectId(objectId) {
    // Attempt 1: filter by formid
    let r1 = null;
    try {
      const d = await apiGet(`/api/data/v9.2/systemforms?$filter=formid eq ${objectId}&$select=name,formxml,objecttypecode,type`);
      r1 = d.value && d.value.length > 0 ? d.value[0] : null;
    } catch (e) {}
    if (r1) return r1;

    // Attempt 2: filter by formidunique
    let r2 = null;
    try {
      const d = await apiGet(`/api/data/v9.2/systemforms?$filter=formidunique eq ${objectId}&$select=name,formxml,objecttypecode,type`);
      r2 = d.value && d.value.length > 0 ? d.value[0] : null;
    } catch (e) {}
    if (r2) return r2;

    // Attempt 3: direct primary key lookup
    let r3 = null;
    try {
      r3 = await apiGet(`/api/data/v9.2/systemforms(${objectId})?$select=name,formxml,objecttypecode,type`);
    } catch (e) {}
    if (r3 && r3.name) return r3;

    // Attempt 4: contains search by first 8 chars of objectId without dashes
    const idNoDashes = objectId.replace(/-/g, '');
    let r4 = null;
    try {
      const d = await apiGet(`/api/data/v9.2/systemforms?$filter=contains(formidunique,'${idNoDashes.substring(0, 8)}')&$select=name,formxml,objecttypecode,type&$top=5`);
      r4 = d.value && d.value.length > 0 ? d.value[0] : null;
    } catch (e) {}
    return r4 || null;
  }

  async function getWebResourceNameById(id) {
    return _firstOrNull(`/api/data/v9.2/webresourceset?$filter=webresourceid eq ${id}&$select=name`);
  }

  // EntityDefinitions primary key IS the MetadataId, so direct lookup works.
  async function getEntityLogicalNameById(metadataId) {
    try { return await apiGet(`/api/data/v9.2/EntityDefinitions(${metadataId})?$select=LogicalName`); } catch (_) { return null; }
  }

  // ── Batch helpers for Missing Dependency checks ──────────────────────────────

  // Fetch EntityDefinitions individually — batch OR filter returns 400 on some orgs
  async function batchGetEntityLogicalNames(metadataIds) {
    if (!metadataIds.length) return [];
    const results = await Promise.all(
      metadataIds.map(async id => {
        try {
          const d = await apiGet(`/api/data/v9.2/EntityDefinitions(${id})?$select=LogicalName,MetadataId,DisplayName`);
          if (d?.LogicalName) return d;
        } catch(e) {}
        return null;
      })
    );
    return results.filter(Boolean);
  }

  // Generic batched id→record resolver: given an entity set, its primary key
  // field, and a list of GUIDs, returns a Map<lowercased id, record> with
  // idField/nameField (+ any extraSelect columns). Used by dependencies.js to
  // turn a dependency record's raw componentobjectid GUID into a real display
  // name — RetrieveDependenciesForDelete never returns the name itself, only
  // the id and componenttype, so a second targeted query per component type
  // is unavoidable.
  async function batchGetNames(entitySet, idField, nameField, ids, extraSelect) {
    if (!ids || !ids.length) return new Map();
    const BATCH = 10;
    const select = [idField, nameField].concat(extraSelect || []).join(',');
    const map = new Map();
    for (let i = 0; i < ids.length; i += BATCH) {
      const chunk = ids.slice(i, i + BATCH);
      const filter = chunk.map(id => `${idField} eq ${id}`).join(' or ');
      try {
        const data = await apiGet(`/api/data/v9.2/${entitySet}?$filter=${encodeURIComponent('(' + filter + ')')}&$select=${select}&$top=${BATCH}`);
        (data.value || []).forEach(r => { if (r[idField]) map.set(String(r[idField]).toLowerCase(), r); });
      } catch (_) {}
    }
    return map;
  }

  // Fetch ALL plugin steps (active and inactive) for multiple entity names using two-step filter approach
  async function getPluginStepsForEntities(entityNames) {
    if (!entityNames.length) return [];
    const ENTITY_BATCH = 10;
    const allSteps = [];
    for (let i = 0; i < entityNames.length; i += ENTITY_BATCH) {
      const chunk = entityNames.slice(i, i + ENTITY_BATCH);
      try {
        const filtersUrl = `/api/data/v9.2/sdkmessagefilters?$filter=${encodeURIComponent('(' + chunk.map(n => `primaryobjecttypecode eq '${n}'`).join(' or ') + ')')}&$select=sdkmessagefilterid,primaryobjecttypecode&$top=500`;
        const filtersData = await apiGet(filtersUrl);
        const filterIdToEntity = new Map((filtersData.value || []).map(f => [f.sdkmessagefilterid, f.primaryobjecttypecode]));
        const filterIds = [...filterIdToEntity.keys()];
        if (!filterIds.length) continue;
        const FILTER_BATCH = 5;
        for (let j = 0; j < filterIds.length; j += FILTER_BATCH) {
          const fc = filterIds.slice(j, j + FILTER_BATCH);
          // No statecode filter — fetch ALL steps (active and inactive)
          const stepsUrl = `/api/data/v9.2/sdkmessageprocessingsteps?$filter=${encodeURIComponent('(' + fc.map(id => `_sdkmessagefilterid_value eq ${id}`).join(' or ') + ')')}&$select=name,_plugintypeid_value,sdkmessageprocessingstepid,_sdkmessagefilterid_value,statecode&$top=200`;
          try {
            const stepsData = await apiGet(stepsUrl);
            for (const step of (stepsData.value || [])) {
              step._entityName = filterIdToEntity.get(step._sdkmessagefilterid_value) || null;
              allSteps.push(step);
            }
          } catch (e) {}
        }
      } catch (e) {}
    }
    return allSteps;
  }

  // Batch-fetch plugintypes by ID (batches of 10)
  async function batchGetPluginTypes(ids) {
    if (!ids.length) return [];
    const BATCH = 10;
    const all = [];
    for (let i = 0; i < ids.length; i += BATCH) {
      const chunk = ids.slice(i, i + BATCH);
      const url = `/api/data/v9.2/plugintypes?$filter=${encodeURIComponent('(' + chunk.map(id => `plugintypeid eq ${id}`).join(' or ') + ')')}&$select=name,_pluginassemblyid_value,plugintypeid&$top=100`;
      try {
        const data = await apiGet(url);
        all.push(...(data.value || []));
      } catch (e) {}
    }
    return all;
  }

  // Batch-fetch pluginassemblies by ID (batches of 10)
  async function batchGetPluginAssemblies(ids) {
    if (!ids.length) return [];
    const BATCH = 10;
    const all = [];
    for (let i = 0; i < ids.length; i += BATCH) {
      const chunk = ids.slice(i, i + BATCH);
      const url = `/api/data/v9.2/pluginassemblies?$filter=${encodeURIComponent('(' + chunk.map(id => `pluginassemblyid eq ${id}`).join(' or ') + ')')}&$select=name,version,pluginassemblyid,modifiedon&$top=100`;
      try {
        const data = await apiGet(url);
        all.push(...(data.value || []));
      } catch (e) {}
    }
    return all;
  }

  // Batch-fetch workflows with XAML by ID (batches of 5 — payloads can be large)
  async function batchGetWorkflowsWithXaml(ids) {
    if (!ids.length) return [];
    const BATCH = 5;
    const all = [];
    for (let i = 0; i < ids.length; i += BATCH) {
      const chunk = ids.slice(i, i + BATCH);
      const url = `/api/data/v9.2/workflows?$filter=${encodeURIComponent('(' + chunk.map(id => `workflowid eq ${id}`).join(' or ') + ')')}&$select=name,workflowid,category,statecode,primaryentity,xaml,modifiedon&$top=50`;
      try {
        const data = await apiGet(url);
        all.push(...(data.value || []));
      } catch (e) {}
    }
    return all;
  }

  // Fetch all main forms (type=2) for a given entity logical name
  async function getSystemFormsByEntity(entityName) {
    const url = `/api/data/v9.2/systemforms?$filter=objecttypecode eq '${entityName}' and type eq 2&$select=name,formid,objecttypecode&$top=50`;
    try {
      const data = await apiGet(url);
      return data.value || [];
    } catch (e) {
      return [];
    }
  }

  // Batch-fetch sdkmessageprocessingsteps by step ID to get their plugintype IDs (batches of 10)
  async function batchGetPluginStepsByIds(stepIds) {
    if (!stepIds.length) return [];
    const BATCH = 10;
    const all = [];
    for (let i = 0; i < stepIds.length; i += BATCH) {
      const chunk = stepIds.slice(i, i + BATCH);
      const url = `/api/data/v9.2/sdkmessageprocessingsteps?$filter=${encodeURIComponent('(' + chunk.map(id => `sdkmessageprocessingstepid eq ${id}`).join(' or ') + ')')}&$select=sdkmessageprocessingstepid,_plugintypeid_value&$top=100`;
      try {
        const data = await apiGet(url);
        all.push(...(data.value || []));
      } catch (e) {}
    }
    return all;
  }

  // ── Security Role Helper — full relationship graph ───────────────────────────

  // Fetch ALL relationships for an entity (1:N, N:1, N:N) — no inner $select,
  // same workaround as Attributes: some relationship properties 400 when
  // selected explicitly, so we take the full objects back.
  async function getEntityRelationships(entityLogicalName) {
    const path = `/api/data/v9.2/EntityDefinitions(LogicalName='${entityLogicalName}')?$select=LogicalName&$expand=OneToManyRelationships,ManyToOneRelationships,ManyToManyRelationships`;
    return apiGet(path);
  }

  // The 8 core CRUD+ privilege types shown in Dynamics' own Security Role
  // editor grid, in the same left-to-right order.
  const CORE_PRIVILEGE_TYPES = ['Create', 'Read', 'Write', 'Delete', 'Append', 'AppendTo', 'Assign', 'Share'];

  // Fetch which security roles have which access level on an entity's 8 core
  // privileges — same data Dynamics' own Security Role editor grid shows.
  //
  // Two-step approach, deliberately avoiding pulling every role in the org
  // with every privilege (which is what a naive "list all roles, expand all
  // their privileges" call would do):
  //   1. EntityDefinitions(...)?$expand=Privileges — cheap, entity-scoped,
  //      gives just this entity's ~8-12 privilege GUIDs (no inner $select,
  //      same 400-on-inner-$select issue as Attributes/Relationships above).
  //   2. One FetchXML query, `role` joined to `roleprivileges` filtered to
  //      just those privilege ids — roleprivileges is the role↔privilege
  //      many-to-many intersect table and isn't reliably queryable via plain
  //      OData $expand with its own columns (PrivilegeDepthMask lives on the
  //      intersect row, not on either side), so FetchXML's link-entity is the
  //      dependable way to pull {role, privilege, depth} triples in one call.
  // Result rows are capped (fetch count) since a large org can have hundreds
  // of roles × 8 privileges — same "don't dump unlimited rows" rule as the
  // FetchXML/compare-records fixes elsewhere in this codebase.
  async function getRolePrivilegeMatrix(entityLogicalName) {
    const meta = await apiGet(`/api/data/v9.2/EntityDefinitions(LogicalName='${entityLogicalName}')?$select=LogicalName&$expand=Privileges`);
    const privileges = (meta.Privileges || []).filter(p => CORE_PRIVILEGE_TYPES.includes(p.PrivilegeType));
    if (!privileges.length) return { privileges: [], roles: [] };

    const idList = privileges.map(p => `<value>${p.PrivilegeId}</value>`).join('');
    const fetchXml = `<fetch count="5000">` +
      `<entity name="role">` +
        `<attribute name="name" /><attribute name="roleid" />` +
        `<order attribute="name" />` +
        `<link-entity name="roleprivileges" from="roleid" to="roleid" link-type="inner" alias="rp">` +
          `<attribute name="privilegedepthmask" /><attribute name="privilegeid" />` +
          `<filter><condition attribute="privilegeid" operator="in">${idList}</condition></filter>` +
        `</link-entity>` +
      `</entity>` +
    `</fetch>`;
    const data = await executeFetchXml('roles', fetchXml);
    const rows = data.value || [];

    // privilegeid → PrivilegeType, so each row can be placed in the right column.
    const typeByPrivilegeId = new Map(privileges.map(p => [p.PrivilegeId.toLowerCase(), p.PrivilegeType]));

    const roleMap = new Map(); // roleid -> { roleName, access: { Create: depthmask, ... } }
    rows.forEach(row => {
      const roleId = row.roleid;
      const pType = typeByPrivilegeId.get((row['rp.privilegeid'] || '').toLowerCase());
      if (!pType) return;
      if (!roleMap.has(roleId)) roleMap.set(roleId, { roleId, roleName: row.name, access: {} });
      roleMap.get(roleId).access[pType] = row['rp.privilegedepthmask'];
    });

    return {
      privileges: CORE_PRIVILEGE_TYPES.filter(t => privileges.some(p => p.PrivilegeType === t)),
      roles: [...roleMap.values()].sort((a, b) => (a.roleName || '').localeCompare(b.roleName || '')),
    };
  }

  // ── Phase 5: Business Rules ──────────────────────────────────────────────────

  // Fetch business rules (category=2 workflows) — active and inactive.
  // entityName is optional: pass it to scope to one entity's rules (the normal
  // case), omit it to get every business rule in the org (solution-checker's
  // missing-dependency scan needs the full set to cross-reference by entity itself).
  async function getBusinessRules(entityName) {
    const filterParts = ['category eq 2'];
    if (entityName) filterParts.push(`primaryentity eq '${entityName}'`);
    const filter = encodeURIComponent(filterParts.join(' and '));
    try {
      return await apiGet(`/api/data/v9.2/workflows?$filter=${filter}&$select=name,workflowid,primaryentity,statecode&$top=2000`);
    } catch (_) {
      // Fallback if primaryentity field is unsupported — omit it and skip entity filtering
      const fallbackFilter = encodeURIComponent('category eq 2');
      return apiGet(`/api/data/v9.2/workflows?$filter=${fallbackFilter}&$select=name,workflowid,statecode&$top=2000`);
    }
  }

  // ── Phase 3: FetchXML Query Execution ───────────────────────────────────────

  // In-memory cache: logical name → entity set name (e.g. "account" → "accounts")
  // Avoids repeated metadata calls during the same session.
  const _entitySetCache = new Map();

  // Resolve the OData entity set name from a logical entity name.
  async function getEntitySetName(entityLogicalName) {
    const cached = _entitySetCache.get(entityLogicalName);
    if (cached) return cached;
    const path = `/api/data/v9.2/EntityDefinitions(LogicalName='${entityLogicalName}')?$select=EntitySetName`;
    const data = await apiGet(path);
    if (!data.EntitySetName) throw new Error(`Could not resolve entity set name for: ${entityLogicalName}`);
    _entitySetCache.set(entityLogicalName, data.EntitySetName);
    return data.EntitySetName;
  }

  // Execute a FetchXML query and return the raw OData JSON response.
  // entitySetName: plural collection name (e.g. "accounts", "contacts")
  // fetchXml: the complete FetchXML string
  async function executeFetchXml(entitySetName, fetchXml) {
    const base = getOrgUrl();
    const url = `${base}/api/data/v9.2/${entitySetName}?fetchXml=${encodeURIComponent(fetchXml)}`;
    let res;
    try {
      res = await fetch(url, {
        method: 'GET',
        credentials: 'include',
        headers: {
          'Accept': 'application/json',
          'OData-MaxVersion': '4.0',
          'OData-Version': '4.0',
          // Request formatted values (labels for lookups/optionsets) and cap page size
          'Prefer': 'odata.include-annotations="OData.Community.Display.V1.FormattedValue",odata.maxpagesize=100',
        },
      });
    } catch (err) {
      throw new Error('Network error — are you on a Dynamics page? ' + err.message);
    }
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new Error('Session may have expired — please refresh the Dynamics page and try again.');
      }
      if (res.status === 404) {
        throw new Error('Component not found (404). It may have been deleted or the URL is incorrect.');
      }
      let detail = '';
      try { detail = (await res.json()).error?.message || ''; } catch (_) {}
      throw new Error(`API ${res.status}: ${detail || res.statusText}`);
    }
    return res.json();
  }

  // ── View Tools ───────────────────────────────────────────────────────────────

  // Fetch a saved query (system view) by GUID; falls back to user query (personal view) on 404.
  async function getSavedQuery(viewId) {
    const sel = '$select=name,fetchxml,layoutxml,querytype,returnedtypecode';
    try {
      return await apiGet(`/api/data/v9.2/savedqueries(${viewId})?${sel}`);
    } catch (err) {
      if (err.message.includes('404') || err.message.includes('not found')) {
        return await apiGet(`/api/data/v9.2/userqueries(${viewId})?${sel}`);
      }
      throw err;
    }
  }

  // Primary key / primary name attribute logical names — used to identify records
  // by their name instead of GUID when comparing across environments.
  async function getEntityKeyAttributes(entityName) {
    return apiGet(`/api/data/v9.2/EntityDefinitions(LogicalName='${entityName}')?$select=PrimaryIdAttribute,PrimaryNameAttribute`);
  }

  // Run a FetchXML query and follow @odata.nextLink until all pages are collected
  // or maxRecords is hit. Requests formatted-value annotations so lookups/optionsets
  // come back as human-readable labels — needed because raw GUIDs never match
  // across environments.
  // Returns { records, truncated } — truncated is true when more pages existed
  // beyond maxRecords, so callers can warn instead of silently dropping rows.
  async function executeFetchXmlAll(entitySetName, fetchXml, maxRecords = 500) {
    const base = getOrgUrl();
    const all = [];
    let url = `${base}/api/data/v9.2/${entitySetName}?fetchXml=${encodeURIComponent(fetchXml)}`;
    let truncated = false;
    while (url) {
      let res;
      try {
        res = await fetch(url, {
          method: 'GET',
          credentials: 'include',
          headers: {
            'Accept': 'application/json',
            'OData-MaxVersion': '4.0',
            'OData-Version': '4.0',
            'Prefer': 'odata.include-annotations="OData.Community.Display.V1.FormattedValue",odata.maxpagesize=500',
          },
        });
      } catch (err) {
        throw new Error('Network error — are you on a Dynamics page? ' + err.message);
      }
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          throw new Error('Session may have expired — please refresh the Dynamics page and try again.');
        }
        let detail = '';
        try { detail = (await res.json()).error?.message || ''; } catch (_) {}
        throw new Error(`API ${res.status}: ${detail || res.statusText}`);
      }
      const data = await res.json();
      all.push(...(data.value || []));
      url = data['@odata.nextLink'] || null;
      if (all.length >= maxRecords) {
        truncated = !!url;
        break;
      }
    }
    return { records: all, truncated };
  }

  // Fetch the Power Platform Environment ID (distinct from the Dataverse
  // OrganizationId) — needed to build make.powerapps.com deep links now that
  // the classic web client's customization pages (tools/systemcustomization/...)
  // have been retired by Microsoft and no longer resolve.
  async function getEnvironmentId() {
    const data = await apiGet(`/api/data/v9.2/RetrieveCurrentOrganization(AccessType=Microsoft.Dynamics.CRM.EndpointAccessType'Default')`);
    return data && data.Detail && data.Detail.EnvironmentId;
  }

  // The maker portal's form editor deep link is solution-scoped — needed to
  // build the "Editar Formulario" link. Every org always has a system
  // solution with uniquename 'Default', so that's the one we resolve to.
  async function getDefaultSolutionId() {
    const path = `/api/data/v9.2/solutions?$select=solutionid,uniquename&$filter=${encodeURIComponent("uniquename eq 'Default'")}`;
    const data = await apiGet(path);
    const sol = data.value && data.value[0];
    return sol ? sol.solutionid : null;
  }

  // ── Workflow Tools ────────────────────────────────────────────────────────────

  // Fetch a workflow record's XAML and metadata by GUID.
  async function getWorkflowXaml(workflowId) {
    return apiGet(`/api/data/v9.2/workflows(${workflowId})?$select=name,xaml,category,statecode,primaryentity`);
  }

  // ── Export ───────────────────────────────────────────────────────────────────

  window.XrmInspectAPI = {
    getOrgUrl,
    setOrgBaseUrl,
    getAttributeMetadata,
    getFieldDependencies,
    getPluginSteps,
    getSolutionById,
    getSolutionComponents,
    getSolutionComponentIds,
    getAllSolutionComponents,
    getPluginStepById,
    getPluginTypeById,
    getPluginAssemblyById,
    getSystemFormXml,
    getSystemFormByObjectId,
    getWebResourceNameById,
    getEntityLogicalNameById,
    // Batch helpers for Missing Dependency checks
    batchGetEntityLogicalNames,
    getPluginStepsForEntities,
    batchGetPluginTypes,
    batchGetPluginAssemblies,
    batchGetWorkflowsWithXaml,
    batchGetPluginStepsByIds,
    getSystemFormsByEntity,
    // Phase 3
    getEntitySetName,
    executeFetchXml,
    // Phase 5
    getEntityMetadataId,
    getEntityRelationships,
    getRolePrivilegeMatrix,
    getBusinessRules,
    getSavedQuery,
    getWorkflowXaml,
    getEntityKeyAttributes,
    executeFetchXmlAll,
    getEnvironmentId,
    getDefaultSolutionId,
    // Phase 6 — Metadata / XML
    getEntityAttributes,
    getStateStatusOptions,
    getPicklistOptions,
    getRecordFieldValues,
    batchGetNames,
    rawGet: apiGet,
  };

})();
