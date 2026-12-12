# Sequent

Sequent u mundëson punëdhënësve dhe studentëve të verifikojnë një kopje diplome kundrejt provës që universiteti ka regjistruar në Compellio. Prototipi për **BlockJump Challenge 1 – Certifications** përdor një universitet fiktiv dhe simulon të dhënat e diplomave të lëshuara nga sistemi universitar.

## Nisja e shpejtë

Kërkohet Node.js 24 ose më i ri.

```sh
npm ci
cp .env.example .env
```

Vendos një fjalëkalim për `ADMIN_PASSWORD` në `.env`, pastaj nis aplikacionin me `npm start`. Hape [faqen kryesore](http://127.0.0.1:3030) dhe [panelin e universitetit](http://127.0.0.1:3030/admin). Paneli përdor emrin `admin` dhe fjalëkalimin nga `.env`.

## Demonstrimi

1. Në panelin e universitetit, shkarko diplomën fiktive të Arta Lekës dhe regjistro fushat e plotësuara paraprakisht.
2. Në faqen publike, ngarko **Diplomën origjinale**, kontrollo fushat e lexuara dhe kliko **Verifiko diplomën**. Programi **Informatike** jep **Përputhet**. Në modalitetin Compellio, verifikimi i parë krijon një transaksion dhe shfaq hash-in e diplomës, bllokun dhe hash-in e transaksionit. Riprovimi shfaq **Diploma ekziston në blockchain** me të njëjtën provë.
3. Ngarko **Kopjen e ndryshuar**. Ajo ka të njëjtin numër diplome, por programi **Juridik** jep **Nuk përputhet**.
4. Provo një numër të paregjistruar ose një ndërprerje të regjistrit. Faqja shfaq **Verifikimi s’është i disponueshëm**.

## Regjistri dhe konfigurimi

| Variabla | Përdorimi |
| --- | --- |
| `REGISTRY_MODE` | `local` përdor SQLite dhe shfaq **Demo lokale**. `compellio` përdor DCAP.Web dhe provën në blockchain. |
| `COMPELLIO_URL` | Adresa e DCAP.Web. Compose në repo e ekspozon në portën `6060`. |
| `CHAIN_RPC_URL` | Adresa e RPC-së së rrjetit testues, zakonisht porta `8545`. |
| `SEQUENT_DB` | Rruga e bazës SQLite. Parazgjedhja është `data/sequent.sqlite`. |
| `DEMO_REGISTRY_DOWN` | Vendos `1` dhe rinise aplikacionin për të simuluar ndërprerjen në modalitetin `local`. |

Për integrimin real, nis DCAP.Web me rrjetin testues dhe vendos `REGISTRY_MODE=compellio` e adresat përkatëse në `.env`. Çelësi i wallet-it konfigurohet te DCAP.Web. Mbaje API-në e regjistrimit në rrjet privat dhe përdor HTTPS nëse paneli ekspozohet jashtë localhost. [Udhëzimet e Compellio](https://github.com/compellio/DCAP.Web#deployment-and-execution)

Repo përmban `docker-compose.yml` që nis regjistrin dhe një rrjet testues lokal me `docker compose up -d`. API-ja ekspozohet në `6060`, rrjeti në `8545`. Në disa Linux me mur zjarri, portat e publikuara nuk arrihen; atëherë përdor rrjetin e host-it me `docker compose -f docker-compose.yml -f docker-compose.host.yml up -d` dhe vendos `COMPELLIO_URL=http://127.0.0.1:8080`.

Sequent dërgon JSON të kanonizuar te `POST /api/v1/TAR` dhe ruan ID-në dhe versionin. Për verifikim, lexon versionin e lëshuar dhe kontrollon checksum-in e kontratës me `getChecksum(version - 1)`. API numëron nga 1, kontrata nga 0. Verifikimi i parë që përputhet regjistron një TAR të dytë, me hash-in e diplomës dhe pa të dhëna personale. Riprovimi i së njëjtës diplomë kthen të njëjtën referencë të verifikimit me HTTP 409. Hash-i identifikon regjistrimin e diplomës, kështu që PDF-ja dhe një foto me të njëjtat fusha përdorin të njëjtën provë. Kur një përgjigje humbet, Sequent kërkon regjistrimin ekzistues përmes `/find` përpara se ta konfirmojë.

## Fushëveprimi dhe privatësia

Sequent lexon PDF me tekst dhe përdor Tesseract lokal për PNG, JPEG dhe skanime PDF pa tekst në faqen e parë. Leximi automatik synon fushat e etiketuara si në dokumentin e demos. Përdoruesi mund t’i korrigjojë fushat para verifikimit. Skedarët përpunohen në memorie. Të dhënat e regjistruara mbeten në SQLite, ndërsa Compellio merr një ID të rastit dhe një hash të llogaritur me një vlerë të rastit.

Prova konfirmon përputhjen e fushave me të dhënat që ka regjistruar lëshuesi. Demoja mbulon një burim universitar. Në një pilot me disa universitete, secili burim duhet të autorizohet veçmas dhe numri i diplomës duhet të lidhet me identifikuesin e institucionit.

## Testet

```sh
npm test
SEQUENT_TEST_REGISTRY=compellio npm test
```

Komanda e dytë kërkon DCAP.Web dhe RPC aktive në një rrjet testues, sepse regjistron një TAR. Testet mbulojnë PDF dhe PNG, autorizimin, përputhjen, kopjen e ndryshuar, riprovimin dhe ndërprerjen e RPC-së.

## Materialet e dorëzimit

- [Drafti i raportit në template-in zyrtar](docs/Raporti-Sequent.docx)
- [Skenari i videos, 1 minutë e 55 sekonda](docs/Skenari-i-videos.md)
- [Brief-i zyrtar i Challenge 1](https://kutia.net/wp-content/uploads/2026/11/BlockJump_Challenge_1_-_Certifications_v1.2.pdf)
