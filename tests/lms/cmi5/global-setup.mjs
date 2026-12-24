import { createTenant } from './lib/player.mjs';

export async function setup({ provide }) {
    provide('playerToken', await createTenant());
}
