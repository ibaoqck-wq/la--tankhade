const {createPrivateKey, createPublicKey, sign, webcrypto} = require('node:crypto');
const {readFile, stat, writeFile} = require('node:fs/promises');
const {openSignedSnapshot} = require('../link-intelligence.js');

const MAX_BYTES = 2 * 1024 * 1024;

async function main(args) {
  if (args.length !== 3) {
    throw new Error('Usage: node scripts/sign-threat-snapshot.cjs MANIFEST.json KEY.pem NEW_SIGNATURE.sig');
  }
  const [manifestPath, keyPath, signaturePath] = args;
  const statSnapshot = await stat(manifestPath);
  if (!statSnapshot.isFile() || statSnapshot.size < 1 || statSnapshot.size > MAX_BYTES) {
    throw new Error('Expected a non-empty manifest of up to 2 MiB.');
  }
  const snapshot = await readFile(manifestPath);
  if (snapshot.length > MAX_BYTES) throw new Error('Manifest exceeds 2 MiB.');
  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(snapshot));
  } catch {
    throw new Error('Invalid UTF-8 JSON manifest.');
  }
  const signingKey = createPrivateKey(await readFile(keyPath));
  if (signingKey.asymmetricKeyType !== 'ec' || signingKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('Expected a P-256 private key.');
  }
  const spki = createPublicKey(signingKey).export({type: 'spki', format: 'der'});
  const publicKey = await webcrypto.subtle.importKey('spki', spki, {name: 'ECDSA', namedCurve: 'P-256'}, false, ['verify']);
  const signature = sign('sha256', snapshot, {key: signingKey, dsaEncoding: 'ieee-p1363'});
  const verified = await openSignedSnapshot(snapshot, {
    signature, publicKey, expectedSource: manifest?.source, allowedLicense: manifest?.license,
    minimumSequence: manifest?.sequence
  });
  if (verified.status !== 'ready') throw new Error('Snapshot does not pass the production signature and freshness checks.');
  await writeFile(signaturePath, signature, {flag: 'wx'});
  process.stdout.write(`${JSON.stringify({
    source: manifest.source, license: manifest.license, sequence: manifest.sequence,
    expiresAt: manifest.expiresAt, publicKeySpkiBase64: spki.toString('base64')
  }, null, 2)}\n`);
}

main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`${error.code ? 'Could not read inputs or create a new signature file.' : error.message}\n`);
  process.exitCode = 1;
});
