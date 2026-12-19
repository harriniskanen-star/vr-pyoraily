# VR-pyöräily 3D-kartalla – prototyyppi

Yksi HTML-tiedosto (`vr-pyoraily.html`), joka toimii suoraan Meta Questin selaimessa (WebXR). Unityä tai sovelluksen asennusta ei tarvita.
Maisema tulee Googlen Photorealistic 3D Tiles -palvelusta, joten paikkoja on koko maailman verran.

## Mitä se tekee
- Ajat reittiä pitkin valitulla nopeudella, ja maailma latautuu edestä sitä mukaa kuin etenet.
- Reitti tulee kolmella tavalla: esimerkkireitit (Pariisi, Rooma, New York, Golden Gate), osoitehaku "mistä → mihin" (Google Routes API, pyöräreitti) tai GPX-tiedosto (Strava, Komoot, Garmin).
- Kädet vapaana: nopeus asetetaan etukäteen, ja kamera kääntyy itse reitin suuntaan pehmeästi.
- Silmien korkeus on säädettävissä 1,5–300 m. Noin 3–10 m näyttää parhaalta, koska Googlen 3D-malli on katutasolla "sulanut".
- VR:ssä näkyy HUD: nopeus, matka ja lähdetiedot.
- Ohjaimet (vapaaehtoiset): oikea tatti = nopeus, vasen tatti = korkeus, A/X = tauko.

## Käyttöönotto
1. **API-avain**: Google Cloud Console → luo projekti → ota käyttöön **Map Tiles API** (ja reittihakua varten **Routes API**) → Credentials → Create API key. Rajaa avain HTTP-referreriin (sivun osoite).
2. **Sivun julkaisu HTTPS:llä** (WebXR vaatii sen). Helpoimmat vaihtoehdot:
   - Netlify Drop (app.netlify.com/drop): vedä kansio, jossa tiedosto on nimellä `index.html`.
   - GitHub Pages: julkinen repo, tiedosto nimellä `index.html`, Settings → Pages.
   Avain ei ole tiedostossa, se syötetään selaimessa ja tallentuu vain laitteelle.
3. **Questissa**: avaa osoite selaimessa → syötä avain → valitse reitti → **Enter VR** → paina A tai ▶ Aja.

## Hinta
Googlen 3D-tiileissä on kuukausittainen ilmaiskiintiö, joka riittää yksityiskäyttöön. Aseta Cloud Consoleen budjettihälytys varmuuden vuoksi.

## Tunnetut rajoitukset ja jatkokehitys
- Nopeus on vakionopeus. Seuraava askel olisi lukea oikea poljentanopeus tai teho pyörän Bluetooth-anturista (FTMS/CSC). Questin selain ei tue Web Bluetoothia, joten se vaatii pienen siltasovelluksen puhelimeen tai natiivin Quest-sovelluksen.
- Mäet eivät vielä vaikuta nopeuteen.
- Esimerkkireittien koordinaatit ovat likimääräisiä. Osoitehaku tai GPX on tarkempi.
- Ei testattu oikealla avaimella eikä Questilla. Sivu käynnistyy, reitti etenee ja virheilmoitukset toimivat.

## Lähdekoodi
`src/main.js` (three.js + 3d-tiles-renderer 0.5.5), `src/template.html`, `src/build.sh` (esbuild niputtaa kaiken yhdeksi tiedostoksi).
