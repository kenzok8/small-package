'use strict';
import { mkstemp } from 'fs';

// Keep arguments out of the shell program and capture only bounded listings.
export function listing(op, timeout) {
    if (index(['--list-sas', '--list-conns'], op) < 0 || timeout < 1)
        die('Invalid inventory request');
    let f = mkstemp();
    if (!f) die('Inventory unavailable');
    let cmd = 'ulimit -f 8193 || exit 1; exec swanctl "$1" 2>/dev/null >/proc/self/fd/' + f.fileno();
    let status = system(['/bin/sh', '-c', cmd, 'list', op], timeout);
    if (status !== 0 || !f.seek(0)) {
        f.close();
        die('Inventory query failed');
    }
    let raw = f.read(4194305);
    f.close();
    if (length(raw) > 4194304) die('Inventory response too large');
    return raw || '';
};

export function terminate(id) {
    if (!match(id, /^[0-9]+$/)) die('Invalid IKE identifier');
    let cmd = 'exec swanctl --terminate --ike-id "$1" --timeout 2 --force >/dev/null 2>&1';
    // A concurrent disconnect may also remove the SA. Callers recheck inventory.
    return system(['/bin/sh', '-c', cmd, 'terminate', id], 5000);
};
