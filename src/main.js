// VR-pyöräily Googlen fotorealistisilla 3D-tiileillä (WebXR, Meta Quest -selain)
import * as THREE from 'three';
import { VRButton } from 'three/examples/jsm/webxr/VRButton.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { TilesRenderer } from '3d-tiles-renderer';
import {
	GoogleCloudAuthPlugin,
	GLTFExtensionsPlugin,
	TileCompressionPlugin,
	TilesFadePlugin,
	UnloadTilesPlugin,
} from '3d-tiles-renderer/plugins';
import { StreetView } from './streetview.js';

const $ = id => document.getElementById( id );
const DEG = Math.PI / 180;

// ---------- Esimerkkireitit (koordinaatit suoria katuja pitkin, likimääräiset) ----------
const DEMO_ROUTES = {
	pariisi: { name: 'Pariisi: Champs-Élysées', pts: [ [ 48.87378, 2.29504 ], [ 48.86557, 2.32116 ] ] },
	rooma: { name: 'Rooma: Via dei Fori Imperiali', pts: [ [ 41.89065, 12.49040 ], [ 41.89540, 12.48310 ] ] },
	newyork: { name: 'New York: 5th Avenue', pts: [ [ 40.76445, -73.97303 ], [ 40.73210, -73.99650 ] ] },
	golden: { name: 'San Francisco: Golden Gate', pts: [ [ 37.80780, -122.47500 ], [ 37.83240, -122.47950 ] ] },
};

// ---------- Tila ----------
const state = {
	route: null, // { pts:[[lat,lon]], cum:[m], total }
	dist: 0,
	speedKmh: Number( localStorage.getItem( 'vrbike.speed' ) || 18 ),
	eyeHeight: Number( localStorage.getItem( 'vrbike.eye2' ) || 12 ),
	paused: true,
	debug: '',
	heading: 0,
	groundH: null,
	eyeH: 0,
	rayCounter: 0,
};

// ---------- Matematiikka ----------
function haversine( a, b ) {
	const R = 6371008.8;
	const dLat = ( b[ 0 ] - a[ 0 ] ) * DEG, dLon = ( b[ 1 ] - a[ 1 ] ) * DEG;
	const s = Math.sin( dLat / 2 ) ** 2 + Math.cos( a[ 0 ] * DEG ) * Math.cos( b[ 0 ] * DEG ) * Math.sin( dLon / 2 ) ** 2;
	return 2 * R * Math.asin( Math.sqrt( s ) );
}
function bearing( a, b ) {
	const φ1 = a[ 0 ] * DEG, φ2 = b[ 0 ] * DEG, Δλ = ( b[ 1 ] - a[ 1 ] ) * DEG;
	const y = Math.sin( Δλ ) * Math.cos( φ2 );
	const x = Math.cos( φ1 ) * Math.sin( φ2 ) - Math.sin( φ1 ) * Math.cos( φ2 ) * Math.cos( Δλ );
	return Math.atan2( y, x );
}
function angleLerp( a, b, t ) {
	let d = ( ( b - a + Math.PI ) % ( 2 * Math.PI ) + 2 * Math.PI ) % ( 2 * Math.PI ) - Math.PI;
	return a + d * t;
}
// Tihennetään reitti ~10 m välein, jotta suorat pätkät seuraavat maan pintaa tasaisesti
function buildRoute( rawPts ) {
	const pts = [];
	for ( let i = 0; i < rawPts.length; i ++ ) {
		const a = rawPts[ i ];
		if ( i === 0 ) { pts.push( a ); continue; }
		const p = rawPts[ i - 1 ];
		const d = haversine( p, a );
		const n = Math.max( 1, Math.ceil( d / 10 ) );
		for ( let k = 1; k <= n; k ++ ) {
			const t = k / n;
			pts.push( [ p[ 0 ] + ( a[ 0 ] - p[ 0 ] ) * t, p[ 1 ] + ( a[ 1 ] - p[ 1 ] ) * t ] );
		}
	}
	const cum = [ 0 ];
	for ( let i = 1; i < pts.length; i ++ ) cum.push( cum[ i - 1 ] + haversine( pts[ i - 1 ], pts[ i ] ) );
	return { pts, cum, total: cum[ cum.length - 1 ] };
}
function pointAt( route, s ) {
	s = Math.max( 0, Math.min( route.total, s ) );
	const { cum, pts } = route;
	let lo = 0, hi = cum.length - 1;
	while ( hi - lo > 1 ) { const m = ( lo + hi ) >> 1; if ( cum[ m ] <= s ) lo = m; else hi = m; }
	const seg = cum[ hi ] - cum[ lo ] || 1;
	const t = ( s - cum[ lo ] ) / seg;
	return [ pts[ lo ][ 0 ] + ( pts[ hi ][ 0 ] - pts[ lo ][ 0 ] ) * t, pts[ lo ][ 1 ] + ( pts[ hi ][ 1 ] - pts[ lo ][ 1 ] ) * t ];
}
function decodePolyline( str ) {
	let i = 0, lat = 0, lng = 0; const out = [];
	while ( i < str.length ) {
		for ( const which of [ 0, 1 ] ) {
			let b, shift = 0, result = 0;
			do { b = str.charCodeAt( i ++ ) - 63; result |= ( b & 0x1f ) << shift; shift += 5; } while ( b >= 0x20 );
			const d = ( result & 1 ) ? ~ ( result >> 1 ) : ( result >> 1 );
			if ( which === 0 ) lat += d; else lng += d;
		}
		out.push( [ lat / 1e5, lng / 1e5 ] );
	}
	return out;
}
function parseGPX( text ) {
	const xml = new DOMParser().parseFromString( text, 'application/xml' );
	let nodes = [ ...xml.getElementsByTagName( 'trkpt' ) ];
	if ( ! nodes.length ) nodes = [ ...xml.getElementsByTagName( 'rtept' ) ];
	return nodes.map( n => [ parseFloat( n.getAttribute( 'lat' ) ), parseFloat( n.getAttribute( 'lon' ) ) ] )
		.filter( p => isFinite( p[ 0 ] ) && isFinite( p[ 1 ] ) );
}

// ---------- Three.js ----------
const renderer = new THREE.WebGLRenderer( { antialias: true } );
renderer.setPixelRatio( Math.min( window.devicePixelRatio, 2 ) );
renderer.setSize( window.innerWidth, window.innerHeight );
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType( 'local' );
renderer.xr.setFoveation( 0.3 );
renderer.xr.setFramebufferScaleFactor( 1.4 ); // Questin oletus on selvästi natiivia pienempi
document.body.appendChild( renderer.domElement );

const SKY = new THREE.Color( 0xa9c8e8 );
const scene = new THREE.Scene();
scene.background = SKY;
const fog = new THREE.Fog( SKY, 1500, 6000 );
scene.fog = fog;

const camera = new THREE.PerspectiveCamera( 70, window.innerWidth / window.innerHeight, 0.5, 1e6 );
scene.add( camera );
const sv = new StreetView( scene );
const isSV = () => $( 'mode' ).value === 'sv';
scene.add( new THREE.HemisphereLight( 0xffffff, 0x666666, 3 ) );

// Työpöytätila: hiirellä katselu
let yaw = 0, pitch = -0.1, dragging = false, lx = 0, ly = 0;
renderer.domElement.addEventListener( 'pointerdown', e => { dragging = true; lx = e.clientX; ly = e.clientY; } );
window.addEventListener( 'pointerup', () => dragging = false );
window.addEventListener( 'pointermove', e => {
	if ( ! dragging ) return;
	yaw -= ( e.clientX - lx ) * 0.004; pitch -= ( e.clientY - ly ) * 0.004;
	pitch = Math.max( - 1.4, Math.min( 1.4, pitch ) ); lx = e.clientX; ly = e.clientY;
} );

// ---------- HUD (näkyy myös VR:ssä) ----------
const hudCanvas = document.createElement( 'canvas' );
hudCanvas.width = 1024; hudCanvas.height = 256;
const hudCtx = hudCanvas.getContext( '2d' );
const hudTex = new THREE.CanvasTexture( hudCanvas );
hudTex.colorSpace = THREE.SRGBColorSpace;
const hud = new THREE.Mesh(
	new THREE.PlaneGeometry( 0.8, 0.2 ),
	new THREE.MeshBasicMaterial( { map: hudTex, transparent: true, fog: false, depthTest: false } ),
);
hud.renderOrder = 999;
hud.position.set( 0, - 0.55, - 1.1 );
hud.rotation.x = - 0.45;
hud.visible = false;
scene.add( hud );
let hudTimer = 0;
function drawHud( attribution ) {
	const c = hudCtx;
	c.clearRect( 0, 0, 1024, 256 );
	c.fillStyle = 'rgba(10,20,30,0.72)';
	c.beginPath(); c.roundRect( 0, 0, 1024, 256, 36 ); c.fill();
	c.fillStyle = '#fff';
	c.font = 'bold 84px system-ui, sans-serif';
	c.fillText( `${state.speedKmh.toFixed( 0 )} km/h`, 40, 110 );
	const done = ( state.dist / 1000 ).toFixed( 2 );
	const tot = state.route ? ( state.route.total / 1000 ).toFixed( 2 ) : '–';
	c.font = 'bold 64px system-ui, sans-serif';
	c.fillText( `${done} / ${tot} km`, 470, 105 );
	c.font = '34px system-ui, sans-serif';
	c.fillStyle = state.paused ? '#ffcf5c' : '#9fe29f';
	c.fillText( state.paused ? 'TAUKO  (A/X = jatka)' : 'Oikea tatti: nopeus · Vasen: korkeus · A/X: tauko', 40, 175 );
	c.fillStyle = '#cfd8e3';
	c.font = '26px system-ui, sans-serif';
	c.font = '22px system-ui, sans-serif';
	c.fillText( ( state.debug || '' ).slice( 0, 110 ), 30, 215 );
	c.font = '20px system-ui, sans-serif';
	c.fillText( attribution.slice( 0, 90 ), 40, 245 );
	hudTex.needsUpdate = true;
}

// ---------- 3D-tiilet ----------
let tiles = null;
const ecefToWorld = new THREE.Matrix4();
const riderFrame = new THREE.Matrix4();
const enu = new THREE.Matrix4();
const vE = new THREE.Vector3(), vN = new THREE.Vector3(), vU = new THREE.Vector3(), vP = new THREE.Vector3();
const vR = new THREE.Vector3(), vF = new THREE.Vector3();

function startTiles( apiKey ) {
	if ( tiles ) { scene.remove( tiles.group ); tiles.dispose(); }
	tiles = new TilesRenderer();
	tiles.registerPlugin( new GoogleCloudAuthPlugin( { apiToken: apiKey, autoRefreshToken: true } ) );
	tiles.registerPlugin( new GLTFExtensionsPlugin( {
		dracoLoader: new DRACOLoader().setDecoderPath( 'https://www.gstatic.com/draco/versioned/decoders/1.5.7/' ),
	} ) );
	tiles.registerPlugin( new TileCompressionPlugin() );
	tiles.registerPlugin( new UnloadTilesPlugin() );
	tiles.registerPlugin( new TilesFadePlugin() );
	tiles.errorTarget = Number( $( 'quality' ).value );
	// Oletusvälimuisti (0,4 Gt) täyttyy kaupungeissa nopeasti, jolloin tarkemmat tiilet eivät lataudu
	tiles.lruCache.minBytesSize = 0.9 * 2 ** 30;
	tiles.lruCache.maxBytesSize = 1.2 * 2 ** 30;
	tiles.group.matrixAutoUpdate = false;
	tiles.addEventListener( 'load-error', e => setStatus( 'Tiilien lataus epäonnistui: ' + ( e.error?.message || e.error ) + ' – tarkista API-avain ja että Map Tiles API on käytössä.', true ) );
	// Anisotrooppinen suodatus: tie ja seinät pysyvät terävinä vinosta kulmasta katsottuna
	const maxAniso = renderer.capabilities.getMaxAnisotropy();
	tiles.addEventListener( 'load-model', ( { scene: model } ) => {
		model.traverse( o => {
			const m = o.material;
			if ( m && m.map ) { m.map.anisotropy = maxAniso; m.map.needsUpdate = true; }
		} );
	} );
	scene.add( tiles.group );
	tiles.setCamera( camera );
}

// Siirretään maailmaa niin, että pyöräilijä on aina origossa ja katse ajosuuntaan (-Z).
// Tämä pitää koordinaatit pieninä (ei värinää VR:ssä) ja kameran XR-tilassa vapaana.
function placeWorld( lat, lon, h, heading ) {
	tiles.ellipsoid.getEastNorthUpFrame( lat * DEG, lon * DEG, h, enu );
	enu.extractBasis( vE, vN, vU );
	vP.setFromMatrixPosition( enu );
	vF.copy( vE ).multiplyScalar( Math.sin( heading ) ).addScaledVector( vN, Math.cos( heading ) );
	vR.copy( vE ).multiplyScalar( Math.cos( heading ) ).addScaledVector( vN, - Math.sin( heading ) );
	riderFrame.makeBasis( vR, vU, vF.negate() ).setPosition( vP );
	ecefToWorld.copy( riderFrame ).invert();
	tiles.group.matrix.copy( ecefToWorld );
	tiles.group.matrixWorldNeedsUpdate = true;
}

// Maan korkeus: säde ylhäältä alas pyöräilijän kohdalla
const raycaster = new THREE.Raycaster();
const down = new THREE.Vector3( 0, - 1, 0 );
function sampleGround() {
	raycaster.set( new THREE.Vector3( 0, 3000, 0 ), down );
	raycaster.far = 10000;
	const hits = raycaster.intersectObject( tiles.group, true );
	if ( ! hits.length ) return;
	let hit = hits[ 0 ];
	if ( state.groundH !== null ) {
		// Ohitetaan puut, sillat ym. selvästi nykyisen tason yläpuolella
		const limit = state.groundH - state.eyeH + 8;
		// Jos kaikki osumat ovat ylempänä (esim. karkea tiili antoi liian matalan arvion), maa on oikeasti ylempänä:
		// otetaan alin pinta.
		hit = hits.find( x => x.point.y < limit ) || hits[ hits.length - 1 ];
	}
	const g = state.eyeH + hit.point.y;
	state.groundH = state.groundH === null ? g : THREE.MathUtils.lerp( state.groundH, g, 0.35 );
}

// ---------- Ohjaimet ----------
function readGamepads( dt ) {
	const session = renderer.xr.getSession();
	if ( ! session ) return;
	for ( const src of session.inputSources ) {
		const gp = src.gamepad;
		if ( ! gp ) continue;
		const y = gp.axes[ 3 ] ?? 0;
		if ( Math.abs( y ) > 0.3 ) {
			if ( src.handedness === 'right' ) setSpeed( state.speedKmh - y * 15 * dt );
			else setEye( state.eyeHeight - y * 20 * dt );
		}
		const btn = gp.buttons[ 4 ]?.pressed; // A / X
		const key = src.handedness + 'btn';
		if ( btn && ! readGamepads[ key ] ) togglePause();
		readGamepads[ key ] = btn;
	}
}
function setSpeed( v ) { state.speedKmh = Math.max( 0, Math.min( 60, v ) ); $( 'speed' ).value = state.speedKmh; $( 'speedVal' ).textContent = state.speedKmh.toFixed( 0 ); localStorage.setItem( 'vrbike.speed', state.speedKmh ); }
function setEye( v ) { state.eyeHeight = Math.max( 1.5, Math.min( 300, v ) ); $( 'eye' ).value = state.eyeHeight; $( 'eyeVal' ).textContent = state.eyeHeight.toFixed( 0 ); localStorage.setItem( 'vrbike.eye2', state.eyeHeight ); }
function togglePause() { if ( state.route ) state.paused = ! state.paused; updatePauseBtn(); }
function updatePauseBtn() { $( 'pause' ).textContent = state.paused ? '▶ Aja' : '⏸ Tauko'; }

window.addEventListener( 'keydown', e => {
	if ( e.target.tagName === 'INPUT' ) return;
	if ( e.code === 'Space' ) { togglePause(); e.preventDefault(); }
	if ( e.code === 'ArrowUp' ) setSpeed( state.speedKmh + 1 );
	if ( e.code === 'ArrowDown' ) setSpeed( state.speedKmh - 1 );
	if ( e.code === 'PageUp' ) setEye( state.eyeHeight + 2 );
	if ( e.code === 'PageDown' ) setEye( state.eyeHeight - 2 );
} );

// ---------- UI ----------
function setStatus( msg, err ) { const s = $( 'status' ); s.textContent = msg; s.className = err ? 'err' : ''; }

function loadRoute( rawPts, name ) {
	if ( ! rawPts || rawPts.length < 2 ) { setStatus( 'Reitissä pitää olla vähintään kaksi pistettä.', true ); return; }
	if ( ! tiles ) { setStatus( 'Syötä ensin API-avain.', true ); return; }
	state.route = buildRoute( rawPts );
	state.dist = 0;
	state.groundH = null;
	state.heading = bearing( state.route.pts[ 0 ], pointAt( state.route, 25 ) );
	state.eyeH = 0;
	state.paused = true;
	updatePauseBtn();
	setStatus( `${name}: ${( state.route.total / 1000 ).toFixed( 2 )} km. Paina ▶ Aja tai Enter VR.` );
	state.routeName = name;
	if ( isSV() ) prepareSV();
}
async function prepareSV() {
	if ( ! state.route ) return;
	const name = state.routeName;
	sv.zoom = Number( $( 'svq' ).value );
	setStatus( 'Haetaan Street View -kuvia reitin varrelta…' );
	try {
		const n = await sv.prepareRoute( localStorage.getItem( 'vrbike.key' ), state.route, pointAt,
			f => setStatus( `Haetaan Street View -kuvia… ${Math.round( f * 100 )} %` ) );
		if ( ! n ) setStatus( 'Reitiltä ei löytynyt Street View -kuvia.', true );
		else setStatus( `${name}: ${( state.route.total / 1000 ).toFixed( 2 )} km, ${n} Street View -kuvaa. Paina ▶ Aja tai Enter VR.` );
	} catch ( err ) {
		setStatus( 'Street View -haku epäonnistui: ' + err.message, true );
	}
}
$( 'mode' ).value = localStorage.getItem( 'vrbike.mode' ) || '3d';
$( 'svq' ).value = localStorage.getItem( 'vrbike.svq' ) || '3';
$( 'mode' ).addEventListener( 'change', () => {
	localStorage.setItem( 'vrbike.mode', $( 'mode' ).value );
	if ( isSV() ) prepareSV(); else sv.clear();
} );
$( 'svq' ).addEventListener( 'change', () => {
	localStorage.setItem( 'vrbike.svq', $( 'svq' ).value );
	if ( isSV() ) prepareSV();
} );

$( 'speed' ).addEventListener( 'input', e => setSpeed( Number( e.target.value ) ) );
$( 'eye' ).addEventListener( 'input', e => setEye( Number( e.target.value ) ) );
$( 'quality' ).addEventListener( 'input', e => { $( 'qualityVal' ).textContent = e.target.value; if ( tiles ) tiles.errorTarget = Number( e.target.value ); } );
$( 'pause' ).addEventListener( 'click', togglePause );
$( 'togglePanel' ).addEventListener( 'click', () => $( 'panel' ).classList.toggle( 'hidden' ) );

// Avain voi tulla linkin #key=... -osasta (ei lähde palvelimelle), tallennetaan ja siivotaan osoitteesta
{
	const m = location.hash.match( /key=([^&]+)/ );
	if ( m ) {
		localStorage.setItem( 'vrbike.key', decodeURIComponent( m[ 1 ] ).trim() );
		history.replaceState( null, '', location.pathname + location.search );
	}
}
$( 'key' ).value = localStorage.getItem( 'vrbike.key' ) || '';
$( 'shareKey' ).addEventListener( 'click', async () => {
	const k = $( 'key' ).value.trim() || localStorage.getItem( 'vrbike.key' );
	if ( ! k ) { setStatus( 'Syötä ensin avain.', true ); return; }
	const link = location.origin + location.pathname + '#key=' + encodeURIComponent( k );
	$( 'shareOut' ).value = link; $( 'shareOut' ).style.display = 'block'; $( 'shareOut' ).select();
	try { await navigator.clipboard.writeText( link ); setStatus( 'Quest-linkki kopioitu leikepöydälle. Lähetä se itsellesi ja avaa Questin selaimessa.' ); } catch { setStatus( 'Kopioi linkki yllä olevasta kentästä.' ); }
} );
$( 'saveKey' ).addEventListener( 'click', () => {
	const k = $( 'key' ).value.trim();
	if ( ! k ) return;
	localStorage.setItem( 'vrbike.key', k );
	startTiles( k );
	setStatus( 'Avain tallennettu. Valitse reitti.' );
} );

for ( const [ id, r ] of Object.entries( DEMO_ROUTES ) ) {
	const o = document.createElement( 'option' ); o.value = id; o.textContent = r.name; $( 'demo' ).appendChild( o );
}
$( 'loadDemo' ).addEventListener( 'click', () => { const r = DEMO_ROUTES[ $( 'demo' ).value ]; loadRoute( r.pts, r.name ); } );

$( 'gpx' ).addEventListener( 'change', async e => {
	const f = e.target.files[ 0 ]; if ( ! f ) return;
	loadRoute( parseGPX( await f.text() ), f.name );
} );

$( 'routeBtn' ).addEventListener( 'click', async () => {
	const key = localStorage.getItem( 'vrbike.key' );
	const from = $( 'from' ).value.trim(), to = $( 'to' ).value.trim();
	if ( ! key || ! from || ! to ) { setStatus( 'Anna API-avain, lähtö ja määränpää.', true ); return; }
	setStatus( 'Haetaan reittiä…' );
	let lastErr = '';
	for ( const mode of [ 'BICYCLE', 'WALK', 'DRIVE' ] ) {
		try {
			const res = await fetch( 'https://routes.googleapis.com/directions/v2:computeRoutes', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'routes.polyline.encodedPolyline,routes.distanceMeters' },
				body: JSON.stringify( { origin: { address: from }, destination: { address: to }, travelMode: mode, languageCode: 'fi' } ),
			} );
			const json = await res.json();
			if ( ! res.ok ) { lastErr = json.error?.message || res.status; continue; }
			const enc = json.routes?.[ 0 ]?.polyline?.encodedPolyline;
			if ( ! enc ) { lastErr = 'ei reittiä tällä kulkutavalla'; continue; }
			loadRoute( decodePolyline( enc ), `${from} → ${to} (${mode === 'BICYCLE' ? 'pyörä' : mode === 'WALK' ? 'kävely' : 'auto'})` );
			return;
		} catch ( err ) { lastErr = err.message; }
	}
	setStatus( 'Reitin haku epäonnistui: ' + lastErr + ' (tarvitaan Routes API samaan avaimeen)', true );
} );

const vrBtn = VRButton.createButton( renderer );
document.body.appendChild( vrBtn );
renderer.xr.addEventListener( 'sessionstart', () => { hud.visible = true; } );
renderer.xr.addEventListener( 'sessionend', () => { hud.visible = false; } );

window.addEventListener( 'resize', () => {
	camera.aspect = window.innerWidth / window.innerHeight;
	camera.updateProjectionMatrix();
	renderer.setSize( window.innerWidth, window.innerHeight );
} );

if ( localStorage.getItem( 'vrbike.key' ) ) { startTiles( localStorage.getItem( 'vrbike.key' ) ); setStatus( 'Valitse reitti.' ); }
setSpeed( state.speedKmh ); setEye( state.eyeHeight ); updatePauseBtn();

// ---------- Pääsilmukka ----------
let lastT = performance.now();
const size = new THREE.Vector2();
renderer.setAnimationLoop( () => {
	const nowT = performance.now(); const dt = Math.min( ( nowT - lastT ) / 1000, 0.1 ); lastT = nowT;
	readGamepads( dt );

	if ( ! renderer.xr.isPresenting ) camera.rotation.set( pitch, yaw, 0, 'YXZ' );

	if ( tiles && state.route ) {
		if ( ! state.paused ) {
			state.dist = Math.min( state.route.total, state.dist + state.speedKmh / 3.6 * dt );
			if ( state.dist >= state.route.total ) { state.paused = true; updatePauseBtn(); setStatus( 'Perillä! 🎉' ); }
		}
		const p = pointAt( state.route, state.dist );
		const ahead = pointAt( state.route, state.dist + 25 );
		const behind = pointAt( state.route, state.dist - 5 );
		const targetHeading = bearing( behind, ahead );
		state.heading = angleLerp( state.heading, targetHeading, Math.min( 1, dt * 1.2 ) );

		if ( state.groundH !== null ) {
			const target = state.groundH + state.eyeHeight;
			state.eyeH = THREE.MathUtils.lerp( state.eyeH, target, Math.min( 1, dt * 3 ) );
		} else {
			state.eyeH = 400; // korkealla kunnes maa löytyy
		}
		if ( isSV() ) {
			sv.update( state.dist, state.heading, dt );
		} else {
			placeWorld( p[ 0 ], p[ 1 ], state.eyeH, state.heading );
			scene.updateMatrixWorld();
			if ( ++ state.rayCounter % 5 === 0 ) sampleGround();
		}
	}
	sv.group.visible = isSV();
	scene.fog = isSV() ? null : fog;
	if ( tiles ) tiles.group.visible = ! isSV();

	if ( tiles && ! isSV() ) {
		// three.js kopioi XR-pään asennon ja projektion tavalliseen kameraan, joten käytetään aina sitä.
		if ( ! tiles.cameras.includes( camera ) ) tiles.setCamera( camera );
		if ( renderer.xr.isPresenting ) {
			const vp = renderer.xr.getCamera().cameras?.[ 0 ]?.viewport;
			state.res = [ vp && vp.z > 0 ? vp.z : 2064, vp && vp.w > 0 ? vp.w : 2208 ];
			tiles.setResolution( camera, state.res[ 0 ], state.res[ 1 ] );
		} else {
			tiles.setResolutionFromRenderer( camera, renderer );
			const v = new THREE.Vector2(); renderer.getDrawingBufferSize( v ); state.res = [ v.x, v.y ];
		}
		camera.updateMatrixWorld();
		tiles.update();
	}

	hudTimer -= dt;
	if ( hudTimer <= 0 ) {
		hudTimer = 0.25;
		const attr = isSV() ? ( sv.copyright || 'Google Street View' ) : tiles ? tiles.getAttributions().filter( a => a.type === 'string' ).map( a => a.value ).join( ' ' ) : '';
		$( 'attrib' ).textContent = attr;
		$( 'stats' ).textContent = state.route
			? `${state.speedKmh.toFixed( 0 )} km/h · ${( state.dist / 1000 ).toFixed( 2 )} / ${( state.route.total / 1000 ).toFixed( 2 )} km`
			: '';
		if ( isSV() ) {
			state.debug = `Street View: ${sv.panos.length} kuvaa reitillä, ${[ ...sv.cache.values() ].filter( e => e.ready ).length} ladattu · kuva ${sv.panos.length ? sv.indexAt( state.dist ) + 1 : 0} (näkyy ${sv.current ? sv.panos.findIndex( p => p.id === sv.current.id ) + 1 : 0}) · ohitettu ${[ ...sv.cache.values() ].filter( e => e.skip ).length}${sv.lastError ? ' · virhe: ' + sv.lastError : ''}`;
			$( 'debug' ).textContent = state.debug;
		} else if ( tiles ) {
			const rt = tiles.lruCache.resourceTracker || tiles.getResourceTracker?.();
			const mb = rt ? ( rt.getTotalBytes() / 2 ** 20 ).toFixed( 0 ) : '?';
			state.debug = `Tiiliä ${tiles.visibleTiles.size} näkyvissä, ${tiles.stats.downloading} latautumassa · muisti ${mb} Mt${tiles.lruCache.isFull() ? ' (TÄYSI)' : ''} · maa ${state.groundH === null ? 'EI LÖYDY' : 'ok'} · korkeus ${state.eyeH.toFixed( 0 )} m · tarkkuus ${tiles.errorTarget} · ${state.res ? state.res.map( Math.round ).join( '×' ) : ''}${renderer.xr.isPresenting ? ' VR' : ''}`;
			$( 'debug' ).textContent = state.debug;
		}
		if ( hud.visible ) drawHud( attr );
	}

	renderer.getSize( size );
	renderer.render( scene, camera );
} );
