const escape = (text) =>
  String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

export function layout(title, content, mode, en, path = '/') {
  const lang = en ? '?lang=en' : '';
  return `<!doctype html><html lang="${en ? 'en' : 'sq'}"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(title)} · Sequent</title><link rel="stylesheet" href="/style.css"><script src="/app.js" defer></script></head>
  <body><header><nav><a class="brand" href="/${lang}">Sequent</a>
  <a href="/admin${lang}">${en ? 'University desk' : 'Paneli i universitetit'}</a>
  <a href="${escape(path)}${en ? '' : '?lang=en'}">${en ? 'Shqip' : 'English'}</a>
  <span class="mode">${mode === 'local' ? (en ? 'Local demo' : 'Demo lokale') : 'Compellio Registry'}</span></nav></header>
  <main>${content}</main></body></html>`;
}

function form(en, demo, id) {
  const labels = en
    ? ['Diploma number', 'Graduate', 'Programme', 'University', 'Issue date']
    : ['Numri i diplomës', 'Emri i të diplomuarit', 'Programi', 'Universiteti', 'Data e lëshimit'];
  const inputs = ['number', 'holder', 'program', 'issuer', 'date']
    .map(
      (key, i) =>
        `<label>${labels[i]}<input name="${key}" ${key === 'date' ? 'type="date"' : ''}
      value="${escape(demo?.[key])}" maxlength="${i === 0 ? 40 : 120}" required></label>`,
    )
    .join('');
  return `<form class="card" data-form="${demo ? 'register' : 'verify'}" autocomplete="off">
    <h2>${demo ? (en ? 'Diploma details' : 'Të dhënat e diplomës') : en ? 'Review all five fields' : 'Kontrollo pesë fushat'}</h2>
    ${id ? `<input type="hidden" name="credentialId" value="${escape(id)}">` : ''}
    ${inputs}
    <button type="submit" class="action">${demo ? (en ? 'Issue and register' : 'Lësho dhe regjistro') : en ? 'Verify diploma' : 'Verifiko diplomën'}</button>
    <div class="feedback" aria-live="polite"></div></form>`;
}

export function verificationPage(en, id) {
  return `<h1>${en ? 'Verify a diploma' : 'Verifiko diplomën'}</h1>
    <p>${en ? 'Compare the details on your copy with the university’s registered record.' : 'Krahaso të dhënat në kopjen tënde me regjistrimin e universitetit.'}</p>
    <div class="columns"><section class="card">
    <h2>${en ? 'Upload a copy' : 'Ngarko një kopje'}</h2>
    ${id ? `<p class="status unavailable">${en ? 'QR linked. Provide the diploma to check it against this specific record.' : 'QR u lexua. Jep të dhënat për krahasim me këtë regjistrim.'}</p>` : ''}
    <label>PDF, PNG, JPEG · 5 MB<input type="file" accept=".pdf,.png,.jpg,.jpeg" data-upload></label>
    <p data-extract-status aria-live="polite"></p>
    <p>${en ? 'The server reads the first page in memory. You can also enter the fields manually. Use fictional data for this demo.' : 'Serveri lexon faqen e parë në memorie. Mund t’i plotësosh fushat edhe me dorë. Përdor të dhëna fiktive.'}</p>
    <hr><h3>${en ? 'What gets checked?' : 'Çfarë kontrollohet?'}</h3>
    <p>${en ? 'The five submitted values must match the issued record. A match does not authenticate the layout, signature or identity of the presenter.' : 'Pesë vlerat e dërguara duhet të përputhen me regjistrimin. Nuk vërtetohen pamja, nënshkrimi apo identiteti i paraqitësit.'}</p>
    ${
      id
        ? ''
        : `<h3>${en ? 'Sample files' : 'Dokumente testuese'}</h3>
    <a href="/demo/diploma.pdf">${en ? 'Original' : 'Origjinali'}</a> · <a href="/demo/kopja.pdf">${en ? 'Altered copy' : 'Kopja e ndryshuar'}</a>
    <p>${en ? 'Issue the sample in the university desk first.' : 'Së pari lësho shembullin nga paneli i universitetit.'}</p>`
    }
    </section>${form(en, null, id)}</div>`;
}

export function issuancePage(en, demo) {
  return `<h1>${en ? 'Issue a diploma' : 'Lësho një diplomë'}</h1>
  <div class="columns">${form(en, demo)}
  <section class="card"><h2>${en ? 'Before issuing' : 'Para lëshimit'}</h2>
  <p>${en ? 'Review the fictional sample or enter a new record. A registered number cannot be reassigned.' : 'Kontrollo shembullin fiktiv ose krijo një diplomë të re. Numri i regjistruar nuk mund të ricaktohet.'}</p>
  <p>${en ? 'Sequent stores the fields locally and registers a salted digest. After confirmation, download the PDF with its verification QR code.' : 'Sequent ruan fushat lokalisht dhe regjistron një hash me vlerë të rastit. Pas konfirmimit, shkarko PDF-në me kodin QR.'}</p>
  <h3>${en ? 'Live preview' : 'Pamja paraprake'}</h3><div data-preview></div></section></div>`;
}
