const form = document.querySelector('form[data-form]');
const upload = document.querySelector('[data-upload]');

upload?.addEventListener('change', async () => {
  const file = upload.files[0];
  if (!file) return;
  const status = document.querySelector('[data-extract-status]');
  upload.disabled = true;
  status.textContent = 'Po lexohen fushat…';
  try {
    if (file.size > 5 * 1024 * 1024) {
      status.textContent = 'Skedari duhet të jetë deri në 5 MB.';
      return;
    }
    const response = await fetch('/api/extract', { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
    const result = await response.json();
    if (!response.ok) {
      status.textContent = result.message;
      return;
    }
    for (const [name, value] of Object.entries(result.claims)) form.elements.namedItem(name).value = value;
    status.textContent = 'Kontrollo fushat e lexuara dhe plotëso ato që mungojnë.';
  } catch {
    status.textContent = 'Leximi s’është i disponueshëm. Plotëso fushat nga diploma.';
  } finally {
    upload.disabled = false;
  }
});

form?.addEventListener('submit', async event => {
  event.preventDefault();
  const button = form.querySelector('[type=submit]');
  const feedback = form.querySelector('.feedback');
  const register = form.dataset.form === 'register';
  button.disabled = true;
  feedback.className = 'feedback';
  feedback.textContent = register ? 'Po regjistrohet…' : 'Po verifikohet…';
  try {
    const response = await fetch(register ? '/api/register' : '/api/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sequent-Request': '1' },
      body: JSON.stringify(Object.fromEntries(new FormData(form))),
    });
    const result = await response.json();
    feedback.textContent = result.message;
    if (result.status) feedback.classList.add('status', result.status);
    if (result.diplomaHash) feedback.append(' · Hashi i diplomës: ' + result.diplomaHash);
    if (result.transaction) {
      feedback.append(' · Blloku: ' + result.transaction.blockNumber);
      feedback.append(' · Transaksioni: ' + result.transaction.transactionHash);
    }
    if (result.reference) feedback.append(' · TAR: ' + result.reference.id + ' · Versioni ' + result.reference.version);
  } catch {
    feedback.textContent = 'Shërbimi s’është i disponueshëm. Provo përsëri.';
  } finally {
    button.disabled = false;
  }
});
