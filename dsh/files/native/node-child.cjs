// A prepared application uses its immutable SDK directly in confined children.
// Re-entering SDK management inside a read-only sandbox incorrectly requires
// the shared SDK mount to be writable. The root-owned launcher is rendered
// from the inspected, fixed runtime binding before the service drops UID.
const path=require('node:path');
const launcher=path.join(__dirname,'node-launch');
process.execPath=launcher;
process.argv[0]=launcher;
