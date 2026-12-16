/*
 * SPDX-License-Identifier: GPL-2.0-only
 *
 * Copyright (C) 2023-2024 ImmortalWrt.org
 */

import { lstat, mkdtemp, readfile, rename, rmdir, unlink, writefile } from 'fs';
import { cursor } from 'uci';
import {
	HP_DIR, domainListPath, findDomainGroupConflict, isBinary,
	normalizeDomainList, shellQuote, splitDomainList, validation
} from '/etc/homeproxy/scripts/homeproxy.uc';

function validDomainListId(id) {
	return type(id) === 'string' && match(id, /^[A-Za-z0-9_]+$/);
}

function normalizeDomainContent(content) {
	if (isBinary(content))
		return null;

	for (let domain in split(content || '', /[\r\n]+/)) {
		domain = trim(domain);
		if (domain && !replace(domain, /^\.+|\.+$/g, ''))
			return null;
	}

	let domains = normalizeDomainList(content);
	for (let domain in domains)
		if (!validation('hostname', domain))
			return null;
	return length(domains) ? join('\n', domains) + '\n' : '';
}

function validateDomainLists(changes, routingMode, groupStates) {
	const uci = cursor();
	uci.load('homeproxy');

	let groups = [], seen = {};
	function appendGroup(id) {
		if (!(id in ['direct', 'proxy']) &&
		    ((id in groupStates ? groupStates[id] : uci.get('homeproxy', id, 'enabled')) === '0'))
			return;
		if (id in seen)
			return;
		seen[id] = true;

		const content = (id in changes) ? changes[id] : readfile(domainListPath(id));
		const domains = normalizeDomainList(content);
		if (length(domains))
			push(groups, { id, ...splitDomainList(domains) });
	}

	appendGroup('direct');
	if (routingMode === 'bypass_mainland_china')
		appendGroup('proxy');
	uci.foreach('homeproxy', 'domain_route', (section) => appendGroup(section['.name']));
	for (let id in keys(changes))
		if (!(id in ['direct', 'proxy']))
			appendGroup(id);

	return findDomainGroupConflict(groups);
}

function installDomainLists(changes) {
	if (system(`mkdir -p ${HP_DIR}/diversion`) !== 0)
		return { result: false, error: 'failed to prepare domain list directory' };

	let staged = [];
	const cleanup = () => {
		let succeeded = true;
		for (let path in staged) {
			if (lstat(path.temporary) && !unlink(path.temporary))
				succeeded = false;
			if (!path.preserve_backup && lstat(path.backup) && !unlink(path.backup))
				succeeded = false;
		}
		return succeeded;
	};

	for (let id in keys(changes)) {
		const file = domainListPath(id), temporary = file + '.new', backup = file + '.rollback';
		const file_stat = lstat(file);
		if ((file_stat && file_stat.type !== 'file') || lstat(temporary) || lstat(backup)) {
			cleanup();
			return { result: false, error: 'domain list transaction requires manual recovery' };
		}

		const original = file_stat ? readfile(file) : null;
		if (original === changes[id])
			continue;

		const path = {
			file, temporary, backup,
			had_original: !!file_stat,
			installed: false,
			preserve_backup: false
		};
		push(staged, path);

		if (file_stat && (original === null || writefile(backup, original) !== length(original))) {
			const clean = cleanup();
			return { result: false, error: clean ? 'failed to back up domain list' : 'failed to back up domain list; transaction files retained' };
		}

		if (writefile(temporary, changes[id]) !== length(changes[id])) {
			const clean = cleanup();
			return { result: false, error: clean ? 'failed to stage domain list' : 'failed to stage domain list; transaction files retained' };
		}
	}

	for (let path in staged) {
		if (!rename(path.temporary, path.file)) {
			let rollback_failed = false;
			for (let i = length(staged) - 1; i >= 0; i--) {
				const committed = staged[i];
				if (!committed.installed)
					continue;

				if (committed.had_original) {
					if (!rename(committed.backup, committed.file)) {
						committed.preserve_backup = true;
						rollback_failed = true;
					}
				} else if (!unlink(committed.file) && lstat(committed.file)) {
					rollback_failed = true;
				}
			}

			if (!cleanup())
				rollback_failed = true;
			return {
				result: false,
				error: rollback_failed ?
					'failed to install domain list; rollback failed, recovery files retained' :
					'failed to install domain list; previous files restored'
			};
		}
		path.installed = true;
	}

	if (!cleanup())
		return { result: true, warning: 'domain lists saved but transaction backup cleanup failed' };

	return { result: true };
}

function writeCertificate(filename, kind) {
	const tmpcert = '/tmp/homeproxy_certificate.tmp';
	const filestat = lstat(tmpcert);

	if (!filestat || filestat.type !== 'file' || filestat.size <= 0) {
		unlink(tmpcert);
		return { result: false, error: 'empty certificate file' };
	}

	const filecontent = readfile(tmpcert);
	unlink(tmpcert);
	if (filecontent === null || isBinary(filecontent)) {
		return { result: false, error: 'illegal file type: binary' };
	}

	const allowed = (kind === 'private') ?
	      [ 'RSA PRIVATE KEY', 'EC PRIVATE KEY', 'PRIVATE KEY' ] :
	      ((kind === 'ech') ? [ 'ECH CONFIGS' ] : [ 'CERTIFICATE' ]),
	      multiple = kind === 'certificate',
	      normalized = replace(trim(filecontent), /\r\n?/g, '\n'),
	      lines = split(normalized, '\n');
	let current, payload = '', blocks = 0, valid = true;

	for (let line in lines) {
		if (!current) {
			if (!line)
				continue;

			const begin = match(line, /^-----BEGIN (.+)-----$/);
			if (!begin || !(begin[1] in allowed)) {
				valid = false;
				break;
			}

			current = begin[1];
			payload = '';
			continue;
		}

		if (line === `-----END ${current}-----`) {
			let decoded;
			try {
				decoded = payload ? b64dec(payload) : null;
			} catch (e) {
				decoded = null;
			}

			if (!decoded) {
				valid = false;
				break;
			}

			current = null;
			payload = '';
			blocks++;
			continue;
		}

		if (!line || match(line, /^-----/) || !match(line, /^[A-Za-z0-9+\/]+={0,2}$/)) {
			valid = false;
			break;
		}
		payload += line;
	}

	if (!valid || current || blocks === 0 || (!multiple && blocks !== 1)) {
		return { result: false, error: 'this does not look like a correct PEM file' };
	}

	const dir = HP_DIR + '/certs';
	const target = `${dir}/${filename}.pem`;
	const data = normalized + '\n';
	if (system(`/bin/mkdir -p ${shellQuote(dir)}`) !== 0)
		return { result: false, error: 'failed to prepare certificate directory' };
	const temp = mkdtemp(dir + '/.upload.XXXXXX');
	if (!temp)
		return { result: false, error: 'failed to stage certificate file' };

	const stage = temp + '/certificate';
	let error;
	if (writefile(stage, data) !== length(data))
		error = 'failed to write certificate file';
	else if (system(`/bin/chown sing-box:sing-box ${shellQuote(dir)} ${shellQuote(stage)}`) !== 0 ||
	         system(`/bin/chmod 700 ${shellQuote(dir)}`) !== 0 ||
	         system(`/bin/chmod 600 ${shellQuote(stage)}`) !== 0)
		error = 'failed to set certificate file permissions';
	else if (!rename(stage, target))
		error = 'failed to install certificate file';

	if (error)
		unlink(stage);
	rmdir(temp);
	return error ? { result: false, error } : { result: true };
}

export const fileMethods = {
	domainlist_read: {
		args: { id: 'id' },
		call: function(req) {
			const id = req.args?.id;
			if (!validDomainListId(id))
				return { content: null, error: 'illegal type' };

			const filecontent = readfile(domainListPath(id));
			return { content: filecontent };
		}
	},
	domainlist_write: {
		args: { lists: {}, routing_mode: 'routing_mode', group_states: {} },
		call: function(req) {
			const lists = req.args?.lists;
			const routingMode = req.args?.routing_mode;
			const groupStates = req.args?.group_states || {};
			if (type(lists) !== 'object' || !(routingMode in ['bypass_mainland_china', 'global']))
				return { result: false, error: 'invalid domain list request' };
			if (type(groupStates) !== 'object')
				return { result: false, error: 'invalid diversion group states' };
			for (let id in keys(groupStates))
				if (!validDomainListId(id) || !(groupStates[id] in ['0', '1']))
					return { result: false, error: 'invalid diversion group states' };

			let changes = {};
			for (let id in keys(lists)) {
				if (!validDomainListId(id) || type(lists[id]) !== 'string')
					return { result: false, error: 'illegal domain list identifier' };

				const content = normalizeDomainContent(lists[id]);
				if (content === null)
					return { result: false, error: `invalid domain in list ${id}` };
				changes[id] = content;
			}

			const conflict = validateDomainLists(changes, routingMode, groupStates);
			if (conflict)
				return {
					result: false,
					error: `domain ${conflict.left.value} conflicts with ${conflict.right.value}`
				};

			return installDomainLists(changes);
		}
	},
	domainlist_remove: {
		args: { id: 'id' },
		call: function(req) {
			const id = req.args?.id;
			if (!validDomainListId(id) || id in ['direct', 'proxy'])
				return { result: false, error: 'illegal domain list identifier' };

			const file = domainListPath(id);
			for (let path in [file, file + '.new']) {
				if (lstat(path) && !unlink(path))
					return { result: false, error: 'failed to remove domain list' };
			}

			return { result: true };
		}
	},

	certificate_write: {
		args: { filename: 'filename' },
		call: function(req) {
			const filename = req.args?.filename;
			switch (filename) {
			case 'client_ca':
			case 'server_publickey':
				return writeCertificate(filename, 'certificate');
			case 'client_ech_conf':
				return writeCertificate(filename, 'ech');
			case 'server_privatekey':
				return writeCertificate(filename, 'private');
			default:
				return { result: false, error: 'illegal certificate filename' };
			}
		}
	}
};
