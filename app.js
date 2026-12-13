const form = document.querySelector('form[data-form]');
const upload = document.querySelector('[data-upload]');
const feedback = form?.querySelector('.feedback');
const preview = document.querySelector('[data-preview]');
const en = document.documentElement.lang === 'en';
const t = (english, albanian) => (en ? english : albanian);

function refresh() {
  feedback.replaceChildren();
  feedback.className = 'feedback';
  if (preview) preview.textContent = [...new FormData(form).values()].join('\n');
}
form?.addEventListener('input', refresh);
if (form) refresh();

function lock(busy) {
  for (const control of form.elements) control.disabled = busy;
  if (upload) upload.disabled = busy;
}

upload?.addEventListener('change', async () => {
  const file = upload.files[0];
  if (!file) return;
  const status = document.querySelector('[data-extract-status]');
  form.reset();
  refresh();
  lock(true);
  status.textContent = t('Reading document…', 'Po lexohen fushat…');
  try {
    if (file.size > 5 * 1024 * 1024) {
      status.textContent = t('Maximum file size is 5 MB.', 'Skedari duhet të jetë deri në 5 MB.');
      return;
    }
    const response = await fetch('/api/extract', {
      method: 'POST',
      headers: { 'Content-Type': file.type },
      body: file,
    });
    if (!response.ok) throw new Error();
    const result = await response.json();
    for (const [name, value] of Object.entries(result.claims))
      form.elements.namedItem(name).value = value;
    status.textContent = t(
      'Check the extracted values and fill any gaps.',
      'Kontrollo fushat e lexuara dhe plotëso ato që mungojnë.',
    );
  } catch {
    status.textContent = t(
      'Unable to read the file. Enter the fields manually.',
      'Leximi s’është i disponueshëm. Plotëso fushat nga diploma.',
    );
  } finally {
    lock(false);
  }
});

function link(url, label) {
  const a = document.createElement('a');
  a.href = url;
  a.textContent = label;
  feedback.append(a);
}

function show(result) {
  const labels = {
    match: result.download ? 'Diploma issued and registered.' : 'All five fields match.',
    mismatch: 'The submitted details do not match this record.',
    unavailable: 'No confirmed proof available. Check the number or retry later.',
  };
  feedback.textContent = en
    ? labels[result.status] || result.errorEnglish || 'Check the details and retry.'
    : result.message;
  if (result.status) feedback.classList.add('status', result.status);
  if (result.download) {
    link(result.download, t('Download issued PDF', 'Shkarko PDF-në'));
    link(result.verify, t('Open QR verification', 'Hap verifikimin QR'));
  }
  if (!result.reference) return;
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = t('Registry evidence', 'Prova e regjistrit');
  details.append(summary);
  const rows = [
    ['ID', result.reference.id],
    [t('Version', 'Versioni'), result.reference.version],
    ['SHA-256', result.diplomaHash],
    [t('Block', 'Blloku'), result.transaction?.blockNumber],
    [t('Transaction', 'Transaksioni'), result.transaction?.transactionHash],
  ];
  for (const [label, value] of rows) {
    if (!value) continue;
    const code = document.createElement('code');
    code.textContent = label + ' · ' + value;
    details.append(code);
  }
  feedback.append(details);
}

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const register = form.dataset.form === 'register';
  const data = Object.fromEntries(new FormData(form));
  lock(true);
  feedback.className = 'feedback';
  feedback.textContent = register
    ? t('Issuing…', 'Po regjistrohet…')
    : t('Verifying…', 'Po verifikohet…');
  try {
    const response = await fetch((register ? '/api/register' : '/api/verify') + (en ? '?lang=en' : ''), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sequent-Request': '1' },
      body: JSON.stringify(data),
    });
    show(await response.json());
  } catch {
    feedback.textContent = t(
      'Service unavailable. Try again.',
      'Shërbimi s’është i disponueshëm. Provo përsëri.',
    );
  } finally {
    lock(false);
  }
});
