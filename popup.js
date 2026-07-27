// XrmInspect Popup

const CONTEXT_LABELS = {
  form:     'Formulario',
  solution: 'Solución',
  view:     'Vista / Lista',
  workflow: 'Workflow',
  default:  'Página Dynamics',
  unknown:  'Desconocido',
};

function renderDynamicsUI(context) {
  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="context-section">
      <div class="context-label">Contexto Actual</div>
      <span class="context-badge ${context}">
        <span class="dot"></span>
        ${CONTEXT_LABELS[context] || 'Desconocido'}
      </span>
    </div>
    <div class="actions">
      <button class="btn-open" id="btn-open-sidebar">Abrir Panel Inspector</button>
    </div>
  `;

  document.getElementById('btn-open-sidebar').addEventListener('click', () => {
    chrome.runtime.sendMessage({ action: 'toggleSidebar' }, () => {
      window.close();
    });
  });
}

chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  const tab = tabs[0];
  if (!tab) return;

  const url = tab.url || '';
  const isDynamics = url.includes('.dynamics.com') || url.includes('.powerapps.com');

  if (!isDynamics) return; // leave the "not a dynamics page" message

  chrome.tabs.sendMessage(tab.id, { action: 'getContext' }, (response) => {
    void chrome.runtime.lastError;
    const context = (response && response.context) ? response.context : 'default';
    renderDynamicsUI(context);
  });
});
