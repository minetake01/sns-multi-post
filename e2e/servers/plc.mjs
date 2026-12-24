// A directory that keeps the last operation per DID, enough for a PDS to create accounts.
import { createServer } from 'node:http';

const operations = new Map();
createServer(async (request, response) => {
  const [, did, path] = decodeURIComponent(request.url).split('/');
  if (request.method === 'POST') {
    let body = '';
    for await (const chunk of request) body += chunk;
    operations.set(did, JSON.parse(body));
    return response.end();
  }
  const operation = operations.get(did);
  if (!operation) return response.writeHead(404).end();
  const { verificationMethods, alsoKnownAs, services, rotationKeys } = operation;
  const data = { did, verificationMethods, alsoKnownAs, services, rotationKeys };
  const document = {
    '@context': ['https://www.w3.org/ns/did/v1'],
    id: did,
    alsoKnownAs,
    verificationMethod: Object.entries(verificationMethods).map(([name, key]) => ({
      id: `${did}#${name}`,
      type: 'Multikey',
      controller: did,
      publicKeyMultibase: key.replace('did:key:', ''),
    })),
    service: Object.entries(services).map(([name, { type, endpoint }]) => ({
      id: `#${name}`,
      type,
      serviceEndpoint: endpoint,
    })),
  };
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(path === 'data' ? data : document));
}).listen(2582);
