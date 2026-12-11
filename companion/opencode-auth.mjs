export const opencodeAuthHeader = (password) => `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
