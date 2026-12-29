# DriveFace Studio — Multi-Client Google Drive Photo Finder

Photographers aur event organizers ke liye multi-client AI photo finder website! Ek saath **10–15+ alag Google Drive folders** add karo — har client ke liye **alag unique shareable link** milega. Client apni link khol kar selfie upload karega to **sirf usi client ki Drive** se uski saari photos automatically mil jayengi aur single ya ZIP download ho jayengi.

## Key Features
- **Photographer Studio Dashboard (`Client Drives`):**
  - **Add Client Drive:** Ek-ek client ka Naam, Event Date, aur Google Drive folder link add karo.
  - **Bulk Add (10–15+ Drives ek saath):** Saari client Drives paste karo (`Client Name | Drive Link` format me ya sirf links) — sabke alag unique share links 1 click me ban jayenge!
  - **Copy Link & Share on WhatsApp:** Har client ke card par ready-to-send WhatsApp share button aur Copy Link button hai.
  - **Copy All Links & Export/Import Backup (JSON):** Apni saari client list save aur restore karne ke liye.
  - **Preview Client View:** Client ko link bhejne se pehle exact wahi screen dekho jo client dekhega.
- **Isolated Client Portal (`?event=<slug>#cfg=...`):**
  - Jab Client 1 apni link open karta hai, to usko **sirf Client 1 ki gallery** dikhti hai — koi doosra client, Drive link, ya Studio dashboard nahi dikhta.
  - Client selfie upload karega (ya live camera selfie lega), AI browser ke andar hi sirf usi Drive ko scan karke matching photos dikha degi.
- **Quick Scan & Local Test Mode:**
  - Bina Google API Key ke apne PC ke local photos par bhi face matching test kar sakte ho.
- **100% Private In-Browser AI + Smart Cache:**
  - `@vladmandic/face-api` seedha browser me chalta hai, koi photo kisi server par upload nahi hoti.
  - `IndexedDB` cache ki wajah se dobara search fast hota hai.
- **Download Options:** Single full-resolution photo download, Select Multiple, aur **Download All (ZIP)**.

## Kaise Chalayein (Run Locally)
1. **`start-server.bat`** par double-click karo *(ya `python server.py` chalao)*
2. Browser me open hoga: **http://localhost:8090**
3. **No-API-Key Mode:** Local server (`server.py`) public Google Drive folders ko **bina kisi Google API Key ke** directly scan aur download kar sakta hai!

## Clients Ko Live Link Kaise Bhejein (Free Hosting)
Local link (`http://localhost:8090/...`) sirf aapke PC par khulta hai. Doosre phones/laptops par clients ko link bhejne ke liye is folder ko free me host kar do:
1. [Netlify Drop](https://app.netlify.com/drop) ya **Vercel / GitHub Pages** par ye `drive-face-finder` folder upload karo.
2. Jo public URL mile (e.g., `https://mystudio.netlify.app`), uspe **Drive Setup** me apni Google API Key daalo.
3. **Important Security Tip:** Google Cloud Console → Credentials → apni API Key ko **HTTP referrers** (`https://mystudio.netlify.app/*`) aur **Google Drive API only** par restrict zaroor karo taaki koi aur aapki API Key misuse na kar sake.
4. Ab **Bulk Add** se 10–15 client Drives paste karo aur sabko unke alag WhatsApp links bhej do!

## Files Structure
- `index.html` — Studio Dashboard, Isolated Client Portal, & Modals
- `css/styles.css` — Responsive design system (light + dark themes)
- `js/studio.js` — Multi-client CRUD, bulk parser, unique URL encoder/decoder, WhatsApp share
- `js/app.js` — Main controller, scanning loop, gallery, lightbox & ZIP downloader
- `js/drive-client.js` — Google Drive API v3 + OAuth client
- `js/face-engine.js` — In-browser face detection & matching
- `js/cache.js` — IndexedDB face descriptor cache
- `js/config.js` — Settings & constants
- `start-server.bat` — One-click Windows launcher
