const { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const backendRoot = path.resolve(__dirname, '..');
const certsDir = path.join(backendRoot, 'certs');
const certPath = path.join(certsDir, 'localhost.crt');
const keyPath = path.join(certsDir, 'localhost.key');
const validDays = 13;

function encodeLength(length) {
  if (length < 0x80) {
    return Buffer.from([length]);
  }

  const bytes = [];
  let value = length;
  while (value > 0) {
    bytes.unshift(value & 0xff);
    value >>= 8;
  }

  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag, ...parts) {
  const value = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), encodeLength(value.length), value]);
}

function sequence(...parts) {
  return tlv(0x30, ...parts);
}

function set(...parts) {
  return tlv(0x31, ...parts);
}

function explicit(tagNumber, ...parts) {
  return tlv(0xa0 + tagNumber, ...parts);
}

function integerFromNumber(value) {
  if (value === 0) {
    return tlv(0x02, Buffer.from([0]));
  }

  const bytes = [];
  let current = value;
  while (current > 0) {
    bytes.unshift(current & 0xff);
    current >>= 8;
  }

  return integerFromBytes(Buffer.from(bytes));
}

function integerFromBytes(bytes) {
  let normalized = Buffer.from(bytes);
  while (normalized.length > 1 && normalized[0] === 0 && (normalized[1] & 0x80) === 0) {
    normalized = normalized.subarray(1);
  }

  if ((normalized[0] & 0x80) !== 0) {
    normalized = Buffer.concat([Buffer.from([0]), normalized]);
  }

  return tlv(0x02, normalized);
}

function oid(value) {
  const parts = value.split('.').map((part) => Number(part));
  const bytes = [parts[0] * 40 + parts[1]];

  for (const part of parts.slice(2)) {
    const encoded = [];
    let current = part;
    encoded.unshift(current & 0x7f);
    current >>= 7;

    while (current > 0) {
      encoded.unshift(0x80 | (current & 0x7f));
      current >>= 7;
    }

    bytes.push(...encoded);
  }

  return tlv(0x06, Buffer.from(bytes));
}

function utf8String(value) {
  return tlv(0x0c, Buffer.from(value, 'utf8'));
}

function ia5String(value) {
  return tlv(0x16, Buffer.from(value, 'ascii'));
}

function utcTime(date) {
  const year = date.getUTCFullYear() % 100;
  const text =
    String(year).padStart(2, '0') +
    String(date.getUTCMonth() + 1).padStart(2, '0') +
    String(date.getUTCDate()).padStart(2, '0') +
    String(date.getUTCHours()).padStart(2, '0') +
    String(date.getUTCMinutes()).padStart(2, '0') +
    String(date.getUTCSeconds()).padStart(2, '0') +
    'Z';

  return tlv(0x17, Buffer.from(text, 'ascii'));
}

function boolean(value) {
  return tlv(0x01, Buffer.from([value ? 0xff : 0x00]));
}

function bitString(bytes, unusedBits = 0) {
  return tlv(0x03, Buffer.concat([Buffer.from([unusedBits]), bytes]));
}

function octetString(bytes) {
  return tlv(0x04, bytes);
}

function contextPrimitive(tagNumber, bytes) {
  return tlv(0x80 + tagNumber, bytes);
}

function pem(label, der) {
  const base64 = der.toString('base64').match(/.{1,64}/g).join('\n');
  return `-----BEGIN ${label}-----\n${base64}\n-----END ${label}-----\n`;
}

function commonName(name) {
  return sequence(set(sequence(oid('2.5.4.3'), utf8String(name))));
}

function extension(extOid, valueDer, critical = false) {
  const parts = [oid(extOid)];
  if (critical) {
    parts.push(boolean(true));
  }
  parts.push(octetString(valueDer));
  return sequence(...parts);
}

function buildSubjectAltName() {
  return sequence(
    contextPrimitive(2, Buffer.from('localhost', 'ascii')),
    contextPrimitive(7, Buffer.from([127, 0, 0, 1])),
    contextPrimitive(7, Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1])),
  );
}

function buildCertificate(publicKeyDer, privateKey) {
  const signatureAlgorithm = sequence(oid('1.2.840.10045.4.3.2'));
  const serial = randomBytes(16);
  serial[0] &= 0x7f;
  if (serial.every((byte) => byte === 0)) {
    serial[serial.length - 1] = 1;
  }

  const now = new Date();
  const notBefore = new Date(now.getTime() - 60_000);
  const notAfter = new Date(now.getTime() + validDays * 24 * 60 * 60 * 1000);
  const subject = commonName('localhost');

  const extensions = explicit(
    3,
    sequence(
      extension('2.5.29.19', sequence(), true),
      extension('2.5.29.15', bitString(Buffer.from([0x80]), 7), true),
      extension('2.5.29.37', sequence(oid('1.3.6.1.5.5.7.3.1'))),
      extension('2.5.29.17', buildSubjectAltName()),
    ),
  );

  const tbsCertificate = sequence(
    explicit(0, integerFromNumber(2)),
    integerFromBytes(serial),
    signatureAlgorithm,
    subject,
    sequence(utcTime(notBefore), utcTime(notAfter)),
    subject,
    publicKeyDer,
    extensions,
  );

  const signature = sign('sha256', tbsCertificate, privateKey);
  return sequence(tbsCertificate, signatureAlgorithm, bitString(signature));
}

function main() {
  fs.mkdirSync(certsDir, { recursive: true });

  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });

  const publicKeyDer = publicKey.export({
    type: 'spki',
    format: 'der',
  });
  const privateKeyPem = privateKey.export({
    type: 'sec1',
    format: 'pem',
  });
  const certificateDer = buildCertificate(publicKeyDer, privateKey);
  const certificatePem = pem('CERTIFICATE', certificateDer);

  fs.writeFileSync(certPath, certificatePem, { encoding: 'utf8' });
  fs.writeFileSync(keyPath, privateKeyPem, { encoding: 'utf8' });

  const cert = new X509Certificate(certificatePem);
  const fingerprint = createHash('sha256').update(cert.raw).digest('hex');

  console.log(`Generated ECDSA P-256 WebTransport certificate: ${certPath}`);
  console.log(`Generated ECDSA P-256 private key: ${keyPath}`);
  console.log(`Validity: ${cert.validFrom} -> ${cert.validTo}`);
  console.log(`Public key type: ${cert.publicKey.asymmetricKeyType}`);
  console.log(`fingerprint256=${fingerprint}`);
}

main();
