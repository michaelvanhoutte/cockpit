/**
 * A Panel's stages ("Board view: a Panel has no stages of its own", issue
 * 1894), in an entry point of their own (`@cockpit/shared/stages`) so the app's
 * initial bundle carries none of it: what reads them is a chunk fetched when
 * it is drawn. The Workspace's read carries the lists on trust.
 */
export * from './domain/stages.js';
