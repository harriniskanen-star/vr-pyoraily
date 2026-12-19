// Street View -tila: Googlen Map Tiles API:n Street View -panoraamat reitin varrelta.
// Jokainen panoraama piirretään pallon sisäpinnalle. Pallo liukuu hieman eteenpäin,
// ja seuraavaan panoraamaan vaihdetaan ristihäivytyksellä.
import * as THREE from 'three';

const API = 'https://tile.googleapis.com/v1';
const DEG = Math.PI / 180;
const RADIUS = 35;
const Y_AXIS = new THREE.Vector3( 0, 1, 0 );

function distM( la1, lo1, la2, lo2 ) {
	const R = 6371008.8, dLa = ( la2 - la1 ) * DEG, dLo = ( lo2 - lo1 ) * DEG;
	const h = Math.sin( dLa / 2 ) ** 2 + Math.cos( la1 * DEG ) * Math.cos( la2 * DEG ) * Math.sin( dLo / 2 ) ** 2;
	return 2 * R * Math.asin( Math.sqrt( h ) );
}
function bearingDeg( la1, lo1, la2, lo2 ) {
	const p1 = la1 * DEG, p2 = la2 * DEG, dl = ( lo2 - lo1 ) * DEG;
	return ( Math.atan2( Math.sin( dl ) * Math.cos( p2 ), Math.cos( p1 ) * Math.sin( p2 ) - Math.sin( p1 ) * Math.cos( p2 ) * Math.cos( dl ) ) / DEG + 360 ) % 360;
}

export class StreetView {

	constructor( scene ) {
		this.group = new THREE.Group();
		this.group.visible = false;
		scene.add( this.group );
		this.key = null;
		this.session = null;
		this.sessionExpiry = 0;
		this.zoom = 3;
		this.panos = []; // [{ id, s }]
		this.cache = new Map(); // id -> { meta, texture, mesh, promise }
		this.current = null;
		this.previous = null;
		this.fade = 1;
		this.copyright = '';
	}

	async ensureSession() {
		if ( this.session && Date.now() < this.sessionExpiry - 60000 ) return this.session;
		const res = await fetch( `${API}/createSession?key=${encodeURIComponent( this.key )}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify( { mapType: 'streetview', language: 'fi-FI', region: 'FI' } ),
		} );
		const json = await res.json();
		if ( ! res.ok ) throw new Error( json.error?.message || 'createSession ' + res.status );
		this.session = json.session;
		this.sessionExpiry = json.expiry ? Number( json.expiry ) * 1000 : Date.now() + 3600e3;
		return this.session;
	}

	q() { return `session=${encodeURIComponent( this.session )}&key=${encodeURIComponent( this.key )}`; }

	// Etsii panoraamat reitin varrelta 8 m välein (100 pistettä per pyyntö)
	async prepareRoute( key, route, pointAt, onProgress ) {
		this.key = key;
		this.clear();
		await this.ensureSession();
		const step = 8;
		const samples = [];
		for ( let s = 0; s <= route.total; s += step ) samples.push( { s, p: pointAt( route, s ) } );
		const ids = [];
		for ( let i = 0; i < samples.length; i += 100 ) {
			const chunk = samples.slice( i, i + 100 );
			const res = await fetch( `${API}/streetview/panoIds?${this.q()}`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify( { locations: chunk.map( c => ( { lat: c.p[ 0 ], lng: c.p[ 1 ] } ) ), radius: 20 } ),
			} );
			const json = await res.json();
			if ( ! res.ok ) throw new Error( json.error?.message || 'panoIds ' + res.status );
			ids.push( ...json.panoIds );
			onProgress?.( 0.5 * Math.min( 1, ( i + 100 ) / samples.length ) );
		}
		const seen = new Set();
		const cand = [];
		ids.forEach( ( id, i ) => {
			if ( ! id || seen.has( id ) ) return;
			seen.add( id );
			cand.push( { id, s: samples[ i ].s } );
		} );
		// Haetaan tiedot jokaisesta kuvasta ja pidetään vain Googlen omat katukuvat
		// (käyttäjien 360-kuvat ovat sisätiloista, monumenttien alta jne.)
		this.meta = new Map();
		let done = 0, next = 0;
		const worker = async () => {
			while ( next < cand.length ) {
				const c = cand[ next ++ ];
				try {
					const r = await fetch( `${API}/streetview/metadata?${this.q()}&panoId=${encodeURIComponent( c.id )}` );
					const m = await r.json();
					if ( r.ok ) this.meta.set( c.id, m );
				} catch { /* ohitetaan */ }
				onProgress?.( 0.5 + 0.5 * ( ++ done ) / cand.length );
			}
		};
		await Promise.all( Array.from( { length: 8 }, worker ) );
		// Enintään yksi kuva ~12 m välein
		const google = cand.filter( c => {
			const m = this.meta.get( c.id );
			return m && /by: google/i.test( m.copyright || '' ) || m && /google/i.test( m.copyright || '' ) && ! /owner/i.test( m.copyright || '' );
		} );
		// Paikataan aukot (esim. nähtävyyksien kohdalla, joissa käyttäjäkuvat peittävät Googlen kuvat)
		// kulkemalla Googlen kuvien omia naapurilinkkejä pitkin.
		const filled = [];
		for ( let k = 0; k < google.length; k ++ ) {
			const a = google[ k ];
			filled.push( a );
			const b = google[ k + 1 ];
			if ( ! b || b.s - a.s < 25 ) continue;
			let cur = this.meta.get( a.id ), curS = a.s;
			const bm = this.meta.get( b.id );
			for ( let step = 0; step < 20 && cur?.links?.length; step ++ ) {
				const want = bearingDeg( cur.lat, cur.lng, bm.lat, bm.lng );
				let best = null, bestD = 60;
				for ( const l of cur.links ) {
					const d = Math.abs( ( ( l.heading - want + 540 ) % 360 ) - 180 );
					if ( d < bestD ) { bestD = d; best = l; }
				}
				if ( ! best || seen.has( best.panoId ) ) break;
				seen.add( best.panoId );
				let m;
				try {
					const r = await fetch( `${API}/streetview/metadata?${this.q()}&panoId=${encodeURIComponent( best.panoId )}` );
					m = await r.json();
					if ( ! r.ok ) break;
				} catch { break; }
				this.meta.set( best.panoId, m );
				const toB = distM( m.lat, m.lng, bm.lat, bm.lng );
				if ( toB < 8 ) break;
				curS = Math.min( b.s - 5, curS + distM( cur.lat, cur.lng, m.lat, m.lng ) );
				filled.push( { id: best.panoId, s: curS } );
				cur = m;
			}
		}
		filled.sort( ( x, y ) => x.s - y.s );
		this.panos = [];
		let lastS = - Infinity;
		for ( const c of filled ) {
			if ( c.s - lastS < 12 ) continue;
			lastS = c.s;
			this.panos.push( c );
		}
		return this.panos.length;
	}

	clear() {
		for ( const e of this.cache.values() ) this.disposeEntry( e );
		this.cache.clear();
		this.panos = [];
		this.current = this.previous = null;
	}

	disposeEntry( e ) {
		if ( e.mesh ) { this.group.remove( e.mesh ); e.mesh.geometry.dispose(); e.mesh.material.dispose(); }
		e.texture?.dispose();
	}

	load( id ) {
		if ( this.cache.has( id ) ) return this.cache.get( id );
		const entry = { id, ready: false };
		entry.promise = ( async () => {
			await this.ensureSession();
			let meta = this.meta?.get( id );
			if ( ! meta ) {
				const mres = await fetch( `${API}/streetview/metadata?${this.q()}&panoId=${encodeURIComponent( id )}` );
				meta = await mres.json();
				if ( ! mres.ok ) throw new Error( meta.error?.message || 'metadata ' + mres.status );
			}
			entry.meta = meta;
			// Ohitetaan käyttäjien omat 360-kuvat (sisätilat, monumenttien alta jne.), käytetään vain Googlen autokuvia
			if ( ! /google/i.test( meta.copyright || '' ) ) { entry.skip = true; return; }
			const scale = 2 ** ( 5 - this.zoom );
			const w = Math.round( meta.imageWidth / scale ), h = Math.round( meta.imageHeight / scale );
			const tw = meta.tileWidth || 512, th = meta.tileHeight || 512;
			const canvas = document.createElement( 'canvas' );
			canvas.width = w; canvas.height = h;
			const ctx = canvas.getContext( '2d' );
			const jobs = [];
			for ( let y = 0; y < Math.ceil( h / th ); y ++ ) {
				for ( let x = 0; x < Math.ceil( w / tw ); x ++ ) {
					const url = `${API}/streetview/tiles/${this.zoom}/${x}/${y}?${this.q()}&panoId=${encodeURIComponent( id )}`;
					jobs.push( fetch( url ).then( r => r.ok ? r.blob() : null ).then( b => b && createImageBitmap( b ) )
						.then( img => { if ( img ) { ctx.drawImage( img, x * tw, y * th ); img.close?.(); } } ).catch( () => {} ) );
				}
			}
			await Promise.all( jobs );
			const tex = new THREE.CanvasTexture( canvas );
			tex.colorSpace = THREE.SRGBColorSpace;
			tex.anisotropy = 4;
			entry.texture = tex;
			const geo = new THREE.SphereGeometry( RADIUS, 96, 48 );
			geo.scale( - 1, 1, 1 );
			const mat = new THREE.MeshBasicMaterial( { map: tex, transparent: true, opacity: 0, fog: false, depthWrite: false } );
			const mesh = new THREE.Mesh( geo, mat );
			mesh.visible = false;
			mesh.renderOrder = - 1;
			entry.mesh = mesh;
			this.group.add( mesh );
			entry.ready = true;
		} )().catch( err => { entry.error = err; entry.skip = true; this.lastError = String( err.message || err ); console.warn( 'Street View', id, err ); } );
		this.cache.set( id, entry );
		return entry;
	}

	indexAt( dist ) {
		let idx = 0;
		for ( let i = 0; i < this.panos.length; i ++ ) if ( this.panos[ i ].s <= dist + 4 ) idx = i; else break;
		return idx;
	}

	// heading = pyöräilijän ajosuunta radiaaneina (myötäpäivään pohjoisesta)
	update( dist, heading, dt ) {
		if ( ! this.panos.length ) return;
		const idx = this.indexAt( dist );

		// Esilataus: kolme seuraavaa, vapautetaan kaukana takana olevat
		// Ladataan järjestyksessä: korkeintaan kaksi kerrallaan, ohitetut eivät laske
		let busy = 0, wanted = 0;
		for ( let i = idx; i < this.panos.length && wanted < 8; i ++ ) {
			const have = this.cache.get( this.panos[ i ].id );
			if ( have?.skip ) continue;
			wanted ++;
			if ( have ) { if ( ! have.ready && ! have.error ) busy ++; continue; }
			if ( busy >= 4 ) break;
			this.load( this.panos[ i ].id ); busy ++;
		}
		for ( const [ id, e ] of this.cache ) {
			const i = this.panos.findIndex( p => p.id === id );
			if ( i < idx - 2 && e !== this.current && e !== this.previous ) { this.disposeEntry( e ); this.cache.delete( id ); }
		}

		// Vaihdetaan uusimpaan valmiiseen panoraamaan, jonka kohdalla ollaan
		let target = null;
		for ( let i = idx; i >= Math.max( 0, idx - 8 ); i -- ) {
			const e = this.cache.get( this.panos[ i ].id );
			if ( e?.ready ) { target = e; target.s = this.panos[ i ].s; break; }
		}
		if ( ! target && ! this.current ) {
			// Alussa: näytetään ensimmäinen valmis kuva, vaikka se olisi hieman edempänä
			for ( let i = idx; i < Math.min( this.panos.length, idx + 8 ); i ++ ) {
				const e = this.cache.get( this.panos[ i ].id );
				if ( e?.ready ) { target = e; target.s = this.panos[ i ].s; break; }
			}
		}
		if ( target && target !== this.current ) {
			if ( this.previous && this.previous !== target ) this.previous.mesh.visible = false;
			this.previous = this.current;
			this.current = target;
			this.fade = 0;
			this.copyright = target.meta?.copyright || '';
		}
		this.fade = Math.min( 1, this.fade + dt / 0.5 );

		// Ryhmä kääntyy niin, että ajosuunta on -Z
		this.group.rotation.y = heading;
		for ( const e of [ this.previous, this.current ] ) {
			if ( ! e?.mesh ) continue;
			const m = e.mesh;
			m.visible = true;
			// Kuvan keskikohta osoittaa panoraaman heading-suuntaan
			m.rotation.set( 0, - ( ( e.meta.heading || 0 ) + 90 ) * DEG, 0 );
			// Pieni liuku eteenpäin antaa liikkeen tunnun panoraamien välillä
			const ahead = Math.max( 0, Math.min( 20, dist - ( e.s || 0 ) ) ) * 0.9;
			m.position.set( 0, 0, ahead );
			m.position.applyAxisAngle( Y_AXIS, - heading );
		}
		if ( this.current?.mesh ) this.current.mesh.material.opacity = this.fade;
		if ( this.previous?.mesh ) {
			this.previous.mesh.material.opacity = 1;
			this.previous.mesh.renderOrder = - 2;
			this.current.mesh.renderOrder = - 1;
			if ( this.fade >= 1 ) { this.previous.mesh.visible = false; }
		}
	}

}
