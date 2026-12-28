#!/usr/bin/ucode
'use strict';
import { record, paths } from './ppp.uc';
record(paths, ARGV, getenv('PPPD_PID'), getenv('PEERNAME'));
