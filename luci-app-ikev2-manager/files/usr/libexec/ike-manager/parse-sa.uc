'use strict';
import { stdin } from 'fs';
import { parse, inventory } from './sa.uc';

let raw = stdin.read(4194305);
if (length(raw) > 4194304 || index(['v2','compat'], ARGV[0]) < 0)
    die('Invalid session input');
let scan = ARGV[1] == 'live' ? inventory : parse;
print(sprintf('%J', scan(raw || '', ARGV[0])));
