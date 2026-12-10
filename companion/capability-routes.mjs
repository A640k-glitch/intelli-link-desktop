// The /capability routes: open, create and save one skill, plugin or tool file. Moved out of handleRoute in
// companion.mjs; the access check and the rest of the library live there and are passed in.
import { randomBytes } from 'node:crypto';
import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';

const OUTSIDE = { status: 403, data: { error: 'That file is outside the allowed library folders.' } };
const LINKED_FILE = { status: 403, data: { error: 'That file has other hard links, so it can not be opened here.' } };
const TOO_BIG = { status: 413, data: { error: 'File is larger than 512 KB.' } };
const NOT_A_FILE = { status: 400, data: { error: 'Not a file' } };

const formatOf = (path) => {
  const ext = extname(path).toLowerCase();
  return ext === '.json' ? 'json' : ext === '.toml' ? 'toml' : ext === '.md' ? 'markdown' : 'text';
};

// allowedPath(path) -> resolved path or null. configFile is backed up before it is saved. onChanged runs after
// a file is created or saved. Returns null for a route it does not own.
export function createCapabilityRoutes({ allowedPath, createCapability, parseBody, configFile, maxEdit, onChanged }) {
  async function open(searchParams) {
    const path = searchParams.get('path');
    const real = await allowedPath(path);
    if (!real) return OUTSIDE;
    const info = await stat(real);
    if (!info.isFile()) return NOT_A_FILE;
    if (info.nlink > 1) return LINKED_FILE;
    if (info.size > maxEdit) return TOO_BIG;
    const content = await readFile(real, 'utf8');
    return {
      status: 200,
      data: {
        path,
        content,
        size: info.size,
        updatedAt: info.mtime.toISOString(),
        editable: true,
        format: formatOf(path),
      },
    };
  }

  async function save(bodyText) {
    const input = parseBody(bodyText);
    const real = await allowedPath(input.path);
    if (!real) return OUTSIDE;
    if (typeof input.content !== 'string') return { status: 400, data: { error: 'Content must be text' } };
    if (Buffer.byteLength(input.content, 'utf8') > maxEdit) return TOO_BIG;
    const info = await stat(real);
    if (!info.isFile()) return NOT_A_FILE;
    if (info.nlink > 1) return LINKED_FILE;
    const isConfig = resolve(input.path) === resolve(configFile);
    if (isConfig) {
      try {
        await writeFile(`${configFile}.intelli-link.bak`, await readFile(configFile));
      } catch {}
    }
    if (typeof input.original === 'string' && (await readFile(real, 'utf8')) !== input.original) {
      return { status: 409, data: { error: 'This file changed on disk. Reopen it before saving.' } };
    }
    const temp = `${real}.${randomBytes(8).toString('hex')}.tmp`;
    await writeFile(temp, input.content, 'utf8');
    await rename(temp, real);
    onChanged();
    return {
      status: 200,
      data: {
        saved: true,
        path: input.path,
        bytes: Buffer.byteLength(input.content, 'utf8'),
        updatedAt: (await stat(real)).mtime.toISOString(),
        backup: isConfig ? `${configFile}.intelli-link.bak` : null,
      },
    };
  }

  return {
    async handle(method, pathname, searchParams, bodyText) {
      if (pathname !== '/capability') return null;
      if (method === 'GET') return open(searchParams);
      if (method === 'PUT') return save(bodyText);
      if (method === 'POST')
        return { status: 201, data: { created: true, capability: await createCapability(parseBody(bodyText)) } };
      return null;
    },
  };
}
