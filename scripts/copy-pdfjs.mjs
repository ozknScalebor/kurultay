#!/usr/bin/env node
/**
 * After the build: PDF.js (Mozilla, Apache-2.0) as the npm package unpdf builds it for use without a browser, in one
 * file next to the code that reads PDFs – so what is built needs no package at run time, as the rest of Kurultay.
 * Its licences are in licenses/pdfjs.
 */
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const to = join(root, 'dist', 'src', 'attachments');
mkdirSync(to, { recursive: true });
copyFileSync(join(root, 'node_modules', 'unpdf', 'dist', 'pdfjs.mjs'), join(to, 'pdfjs.mjs'));
