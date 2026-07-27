# XrmInspect — Chrome Extension for Dynamics 365

## What this is
A Chrome extension that inspects Dynamics 365 / Power Platform pages and shows developer tools: field inspector, dependency analyzer, solution checker, missing dependencies, saved FetchXML queries, and more.

## File structure
- `api.js` — ALL Dataverse Web API calls. Add new API functions here only.
- `features/ui-core.js` — state object, sidebar shell, helpers (h, copyText), SPA navigation, context detection, renderSidebar(), init(). Exports window.XrmInspect at the bottom.
- `features/form-info.js` — Form Info card, entity metadata panel, FormXML copy
- `features/form-inspector.js` — Field Inspector, Unlock Field, Subgrid Inspector, Logical Name Overlay
- `features/dependencies.js` — "¿Qué usa este campo?", Plugin Chain
- `features/solution-checker.js` — Missing dependencies: plugins, web resources, workflow assemblies, business rules
- `features/solution-inspector.js` — Solution component list
- `features/view-tools.js` — FetchXML and LayoutXML tools
- `features/workflow-tools.js` — Workflow XAML download/copy
- `features/my-queries.js` — Saved FetchXML queries with run/edit/delete

## Shared globals
All feature files share `window.XrmInspect` defined at the bottom of ui-core.js.
No ES6 imports/exports — all files load as content scripts in the same page context.
Feature files call each other's functions directly as globals.

## Key rules
- ALL UI text must be in Spanish
- NEVER prefix apiGet() calls with orgUrl — it prepends the org URL automatically
- NEVER inject inline scripts into the page — use chrome.scripting.executeScript with world: 'MAIN'
- All page-context functions (getFormInfo, getFieldInfo, etc.) must be standalone named functions, no closures
- All API calls use credentials: 'include' — no auth handling needed
- Target pages: *.dynamics.com and *.powerapps.com

## Context detection
- `form` → URL contains pagetype=entityrecord
- `view` → URL contains pagetype=entitylist  
- `solution` → URL contains tools/solution/edit.aspx or make.powerapps.com/.../solutions/
- `workflow` → URL contains sfa/workflow/edit.aspx
- `default` → any other Dynamics page

## Known issues to keep in mind
- componenttype 91 in solutioncomponents can store either pluginassemblyid OR sdkmessageprocessingstepid — check both
- EntityDefinitions batch OR-filter returns 400 — always fetch individually
- formid in solutioncomponents (componenttype 26) does not match formid or formidunique on systemforms directly
- Workflow assemblies are referenced via AssemblyQualifiedName="ClassName, AssemblyName, Version=..." pattern in XAML
- Default solution detection: use uniquename === 'default' or uniquename === 'active' only — no hardcoded GUIDs

## Assembly exclusion list (never flag these as missing)
msdyncrmWorkflowTools, LAT.WorkflowUtilities, Kaskela, Microsoft., System., mscorlib, msdyn_, Dynamics.

## Dataverse API — Campos que NO existen
- `systemform` NO tiene `statecode` — usar `ismanaged` (false=personalizado, true=administrado)
- `systemform` NO tiene `_solutionid_value`
- `AttributeMetadata` base NO tiene `MaxLength`, `MinValue`, `MaxValue`, `Targets` — son propiedades de subtipos, solo disponibles via `$expand=Attributes` sin `$select` interno
- `$select` en `$expand=Attributes(...)` NO puede incluir `MaxLength`, `MinValue`, `MaxValue`, `Targets` — da 400
- `$orderby=type` en systemforms da 400 — `type` es palabra reservada en OData, ordenar en JS
- `$filter` con `ne` (not equal) en campos integer puede fallar en algunos orgs — filtrar en JS

## componenttype mapping (confirmado por debug)
- 26 = systemform (formularios) — los objectids pueden NO coincidir con formid/formidunique actuales si el form fue recreado
- 29 = workflow/business rule
- 55 = web resource
- 61 = web resource (alternativo)
- 90 = plugin assembly (assemblyId)
- 91 = workflow assembly (assemblyId) — IGUAL que 90, ambos son assemblyIds
- 92 = plugin step (stepId, NO assemblyId)

## Workflow statecode
- 0 = Borrador (draft, no publicado) → icono 📝
- 1 = Activo (publicado) → icono ✅
- 2 = Inactivo → icono ❌
- Para deduplicar por nombre: prioridad 1 > 0 > 2
