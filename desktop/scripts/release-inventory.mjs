// Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = dirname(desktop);
const resources = join(desktop, 'src-tauri/resources');
const licenses = join(resources, 'licenses');
const target = 'aarch64-apple-darwin';
const nodeVersion = 'v24.23.0';
const px0Revision = '02db0c7bac764192c0e5cd55e4cbfc7db1a38ac0';
const ripgrepRevision = '3a612f88b8';
const ripgrepSource = `https://codeload.github.com/BurntSushi/ripgrep/tar.gz/${ripgrepRevision}`;
const ripgrepBinaryHash = '6ef40346bf31fcce79d9614c7745c198542925a0c7d4911e1ffe794c53392ac1';
// These crates omit the notices from the upstream revisions in their crate archives.
const cargoSourceNotices = {
	'alloc-stdlib@0.3.0': 'alloc-stdlib.txt',
	'block2@0.6.2': 'objc2.txt',
	'dispatch2@0.3.1': 'objc2.txt',
	'objc2@0.6.5': 'objc2.txt',
	'objc2-app-kit@0.3.2': 'objc2.txt',
	'objc2-core-foundation@0.3.2': 'objc2.txt',
	'objc2-encode@4.1.0': 'objc2.txt',
	'objc2-exception-helper@0.1.1': 'objc2.txt',
	'objc2-foundation@0.3.2': 'objc2.txt',
	'objc2-osa-kit@0.3.2': 'objc2.txt',
	'objc2-quartz-core@0.3.2': 'objc2.txt',
	'objc2-web-kit@0.3.2': 'objc2.txt',
};

function run(command, args, cwd = root) {
	return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 16 * 1024 * 1024 }).trimEnd();
}

function readJson(path) {
	return JSON.parse(readFileSync(path, 'utf8'));
}

function sha256(path) {
	return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function copyNotices(sourceDir, id, explicitFile) {
	const files = readdirSync(sourceDir, { withFileTypes: true })
		.filter(entry => entry.isFile() && /^(?:licen[cs]es?|notice|copying|copyright|unlicense|patents)(?:[._-].*)?$/i.test(entry.name))
		.map(entry => join(sourceDir, entry.name));
	if (explicitFile && !files.includes(explicitFile)) {
		files.push(explicitFile);
	}
	if (!files.length) {
		throw new Error(`No redistributable notice found for ${id} in ${sourceDir}.`);
	}
	const destination = join(licenses, id);
	mkdirSync(destination, { recursive: true });
	for (const path of files) {
		const target = join(destination, basename(path));
		rmSync(target, { force: true });
		writeFileSync(target, readFileSync(path));
	}
	return `licenses/${id}`;
}

function collectNpm(ripgrepPackage) {
	const lock = readJson(join(root, 'package-lock.json'));
	const packages = new Map([['node_modules/@vscode/ripgrep', ripgrepPackage]]);
	for (const [workspace, metafile] of [
		['desktop', 'ui-metafile.json'],
		['desktop', 'metafile.json'],
		['harness', 'metafile.json'],
	]) {
		const { outputs } = readJson(join(root, workspace, 'dist', metafile));
		for (const output of Object.values(outputs)) {
			for (const [input, { bytesInOutput }] of Object.entries(output.inputs)) {
				const packagePath = input.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/)?.[0];
				if (!bytesInOutput || !packagePath) {
					continue;
				}
				const directory = resolve(root, workspace, packagePath);
				packages.set(directory.slice(root.length + 1), directory);
			}
		}
	}
	return [...packages.entries()].sort().map(([path, directory]) => {
		const { name, version, license } = readJson(join(directory, 'package.json'));
		const locked = lock.packages[path];
		if (version !== locked?.version || !locked.resolved || !license) {
			throw new Error(`Cannot reconcile the installed npm package ${name}@${version} with ${path} in package-lock.json.`);
		}
		const notices = copyNotices(directory, `npm/${name}@${version}`);
		return { name, version, license, source: locked.resolved, integrity: locked.integrity, notices };
	});
}

function collectCargo(project, features = []) {
	const tree = run('cargo', [
		'tree', '--locked', '--target', target, '--edges', 'normal,no-proc-macro',
		'--prefix', 'none', '--charset', 'ascii', '--format', '{p}', ...features,
	], project);
	const linked = new Set(tree.split('\n').map(line => line.split(' ').slice(0, 2).join(' ')));
	const metadata = JSON.parse(run('cargo', [
		'metadata', '--locked', '--format-version', '1', '--filter-platform', target, ...features,
	], project));
	return metadata.packages.filter(pkg => linked.has(`${pkg.name} v${pkg.version}`) && pkg.name !== 'core-agent-desktop')
		.map(pkg => {
			const directory = dirname(pkg.manifest_path);
			// The ripgrep workspace's internal crates share the root licensing files.
			const licenseDir = pkg.source ? directory : project;
			const licenseFile = pkg.license_file ? resolve(directory, pkg.license_file) : undefined;
			const id = `${pkg.name}@${pkg.version}`;
			const fallback = cargoSourceNotices[id];
			const notices = fallback ? `licenses/${fallback}` : copyNotices(licenseDir, `cargo/${id}`, licenseFile);
			const source = pkg.source?.startsWith('registry+')
				? `https://static.crates.io/crates/${pkg.name}/${pkg.name}-${pkg.version}.crate`
				: pkg.source ?? `https://github.com/BurntSushi/ripgrep/tree/${ripgrepRevision}`;
			return { name: pkg.name, version: pkg.version, license: pkg.license, source, notices };
		});
}

function collectRust() {
	const version = run('rustc', ['--version', '--verbose']);
	const sysroot = run('rustc', ['--print', 'sysroot']);
	const docDirs = [join(sysroot, 'share/doc/rust'), join(sysroot, 'share/doc/rustc')];
	const libraryNotice = 'COPYRIGHT-library.html';
	const documentDir = docDirs.find(directory => existsSync(join(directory, libraryNotice))
		&& existsSync(join(directory, 'licenses/MIT.txt')) && existsSync(join(directory, 'licenses/Apache-2.0.txt')));
	const destination = join(licenses, 'rust/runtime');
	rmSync(destination, { recursive: true, force: true });
	if (documentDir) {
		mkdirSync(destination, { recursive: true });
		cpSync(join(documentDir, libraryNotice), join(destination, libraryNotice));
		cpSync(join(documentDir, 'licenses'), join(destination, 'licenses'), { recursive: true });
		return { version, notices: 'licenses/rust/runtime' };
	}
	const licenseDir = [sysroot, ...docDirs].find(directory => existsSync(join(directory, 'LICENSE-MIT'))
		&& existsSync(join(directory, 'LICENSE-APACHE')));
	if (!licenseDir) {
		throw new Error(`No Rust standard library notices found beneath ${sysroot}.`);
	}
	return { version, notices: copyNotices(licenseDir, 'rust/runtime') };
}

function collectGo(binary) {
	const buildInfo = run('go', ['version', '-m', binary]);
	const lines = buildInfo.split('\n');
	const version = lines[0].slice(lines[0].lastIndexOf(': ') + 2);
	const settings = Object.fromEntries(lines.filter(line => line.startsWith('\tbuild\t'))
		.map(line => line.slice('\tbuild\t'.length).split(/=(.*)/s).slice(0, 2)));
	if (settings['vcs.revision'] !== px0Revision || settings.GOOS !== 'darwin' || settings.GOARCH !== 'arm64' || /^\s*=>/m.test(buildInfo)) {
		throw new Error('Release inventory requires the pinned darwin/arm64 px0 build without Go module replacements.');
	}
	if (run('go', ['env', 'GOVERSION']) !== version) {
		throw new Error(`Use the same Go toolchain as the bundled px0 (${version}) to collect its runtime notices.`);
	}
	copyNotices(run('go', ['env', 'GOROOT']), 'go/runtime');
	const modules = lines.filter(line => line.startsWith('\tdep\t')).map(line => {
		const [, , name, version, checksum] = line.split('\t');
		const source = JSON.parse(run('go', ['mod', 'download', '-json', `${name}@${version}`]));
		if (source.Sum !== checksum) {
			throw new Error(`Go module checksum mismatch for ${name}@${version}.`);
		}
		const notices = copyNotices(source.Dir, `go/${name}@${version}`);
		return { name, version, checksum, source: `https://pkg.go.dev/${name}@${version}`, notices };
	});
	return { version, settings, modules, notices: 'licenses/go/runtime' };
}

function makeSbom(inventory) {
	const npm = inventory.npm.map(pkg => ({ ...pkg, ecosystem: 'npm' }));
	const cargo = [...inventory.cargo.desktop, ...inventory.cargo.ripgrep]
		.map(pkg => ({ ...pkg, ecosystem: 'cargo' }));
	const go = inventory.go.modules.map(pkg => ({ ...pkg, ecosystem: 'golang' }));
	const runtimes = [
		{ name: 'node', version: inventory.node.version.slice(1), ecosystem: 'generic', type: 'application', source: inventory.node.source },
		{ name: 'px0', version: inventory.px0.revision, ecosystem: 'generic', type: 'application', source: inventory.px0.source, license: 'MIT' },
		{ name: 'ripgrep', version: inventory.ripgrep.binary.match(/^ripgrep (\S+)/)?.[1], ecosystem: 'generic', type: 'application', source: inventory.ripgrep.source, license: 'Unlicense OR MIT' },
		{ name: 'PCRE2', version: inventory.ripgrep.pcre2.version, ecosystem: 'generic', source: inventory.ripgrep.pcre2.source, license: 'BSD-3-Clause WITH PCRE2-exception' },
		{ name: 'stdlib', version: inventory.go.version.slice(2), ecosystem: 'golang', license: 'BSD-3-Clause' },
	];
	const components = new Map();
	for (const pkg of [...npm, ...cargo, ...go, ...runtimes]) {
		const name = pkg.name.split('/').map(encodeURIComponent).join('/');
		const purl = `pkg:${pkg.ecosystem}/${name}@${encodeURIComponent(pkg.version)}`;
		components.set(purl, {
			type: pkg.type || 'library', name: pkg.name, version: pkg.version, purl,
			'bom-ref': purl,
			licenses: pkg.license ? [{ expression: pkg.license.replace(/\s*\/\s*/g, ' OR ') }] : undefined,
			externalReferences: pkg.source ? [{ type: 'distribution', url: pkg.source }] : undefined,
		});
	}
	return {
		bomFormat: 'CycloneDX', specVersion: '1.6', version: 1,
		metadata: { component: { type: 'application', name: 'Agni', version: inventory.agni.version,
			licenses: [{ expression: inventory.agni.license }], externalReferences: [{ type: 'distribution', url: inventory.agni.source }] } },
		components: [...components.values()],
	};
}

if (process.platform !== 'darwin' || process.arch !== 'arm64' || process.version !== nodeVersion) {
	throw new Error(`Build the macOS release with Node ${nodeVersion} on Apple Silicon.`);
}
const checkout = existsSync(join(root, '.git'));
const commit = checkout ? run('git', ['rev-parse', 'HEAD']) : process.env.AGNI_SOURCE_COMMIT;
if (!commit || !/^[0-9a-f]{40}$/.test(commit)) {
	throw new Error('Set AGNI_SOURCE_COMMIT to the released commit SHA when building from a source archive.');
}
const trackedFilesModified = checkout ? Boolean(run('git', ['status', '--porcelain', '--untracked-files=no'])) : null;
if (process.env.GITHUB_ACTIONS === 'true' && trackedFilesModified !== false) {
	throw new Error('Release CI requires a clean tracked source tree for the matching source archive.');
}
const node = join(resources, 'bin/node');
const px0 = join(resources, 'bin/px0');
const rg = join(resources, 'bin/rg');
const inventoryPath = join(resources, 'release-inventory.json');
const sbomPath = join(resources, 'agni-macos.cdx.json');
rmSync(inventoryPath, { force: true });
rmSync(sbomPath, { force: true });
if (run(node, ['--version']) !== nodeVersion || sha256(rg) !== ripgrepBinaryHash) {
	throw new Error('Bundled Node or ripgrep differs from the audited release input.');
}
const scratch = mkdtempSync(join(tmpdir(), 'agni-release-inventory-'));
try {
	const archive = join(scratch, 'ripgrep.tar.gz');
	run('curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '2', '--max-time', '60', '--output', archive, ripgrepSource]);
	if (sha256(archive) !== '2dc61a1af68df7ee4b013eb44c9ae415c8994593e731a3329f458cc61ed1ec2c') {
		throw new Error('Pinned ripgrep source archive checksum mismatch.');
	}
	run('tar', ['-xzf', archive, '--strip-components=1', '-C', scratch]);
	const npm = collectNpm(join(root, 'node_modules/@vscode/ripgrep'));
	const desktopCargo = collectCargo(join(desktop, 'src-tauri'), ['--features', 'tauri/custom-protocol']);
	const ripgrepCargo = collectCargo(scratch, ['--features', 'pcre2']);
	const rust = collectRust();
	const go = collectGo(px0);
	const patch = join(desktop, 'px0-embedded.patch');
	const manifest = {
		target,
		agni: {
			version: readJson(join(desktop, 'package.json')).version,
			commit,
			trackedFilesModified,
			source: `https://github.com/${process.env.GITHUB_REPOSITORY || 'getagni/agni'}/archive/${commit}.tar.gz`,
			license: 'AGPL-3.0-only',
			notices: 'licenses/Agni-LICENSE.txt',
		},
		node: {
			version: nodeVersion, sha256: sha256(node), components: process.versions,
			npmVersion: run('npm', ['--version']), source: process.release.sourceUrl, notices: 'licenses/node.txt',
		},
		px0: {
			revision: px0Revision, sha256: sha256(px0), patch: 'desktop/px0-embedded.patch', patchSha256: sha256(patch),
			source: `https://github.com/px0-ai/px0/tree/${px0Revision}`, notices: 'licenses/px0.txt',
			onDemandBrowserAsset: { name: 'mermaid', version: '12.0.0', notices: 'licenses/px0-mermaid.txt' },
		},
		ripgrep: {
			binary: run(rg, ['--version']), archiveVersion: 'v15.0.1', revision: ripgrepRevision, sha256: ripgrepBinaryHash,
			source: ripgrepSource, prebuilt: 'https://github.com/microsoft/ripgrep-prebuilt/releases/tag/v15.0.1',
			pcre2: { version: '10.45', source: 'https://github.com/PCRE2Project/pcre2/tree/pcre2-10.45', notices: 'licenses/pcre2.txt' },
		},
		npm,
		cargo: { desktop: desktopCargo, ripgrep: ripgrepCargo, rust },
		go,
		macosSdk: run('xcrun', ['--sdk', 'macosx', '--show-sdk-version']),
	};
	writeFileSync(inventoryPath, `${JSON.stringify(manifest, null, 2)}\n`);
	writeFileSync(sbomPath, `${JSON.stringify(makeSbom(manifest), null, 2)}\n`);
	console.log(`Inventoried ${npm.length} npm packages, ${desktopCargo.length} desktop Cargo crates, ${ripgrepCargo.length} ripgrep Cargo crates, and ${go.modules.length} Go modules.`);
} finally {
	rmSync(scratch, { recursive: true, force: true });
}
