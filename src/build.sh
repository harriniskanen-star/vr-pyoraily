cd /tmp/pk && NODE_PATH=/tmp/pk/node_modules ./node_modules/.bin/esbuild /tmp/app/src/main.js --bundle --format=esm --minify --target=es2020 --outfile=/tmp/app/bundle.js --log-level=warning && python3 -c "
t=open('/tmp/app/src/template.html').read(); b=open('/tmp/app/bundle.js').read().replace('</script','<\\\\/script')
open('/tmp/app/vr-pyoraily.html','w').write(t.replace('/*BUNDLE*/',b))"
