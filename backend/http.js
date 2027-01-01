// JSON requests over Bun's fetch. Every call resolves to { status, data } and
// throws on anything but 2xx, with err.response = { status, data }.

const withParams = (url, params) => {
	if (!params) return url;
	const target = new URL(url);
	for (const [key, value] of Object.entries(params)) {
		// archive.org reads a list as fl[]=a&fl[]=b
		if (Array.isArray(value)) for (const v of value) target.searchParams.append(`${key}[]`, v);
		else if (value !== undefined && value !== null) target.searchParams.append(key, value);
	}
	return target.href;
};

// Any content type: not every *Arr answer is labelled as JSON.
const parse = (text) => {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
};

export const assertOk = (response, data) => {
	if (response.ok) return;
	const err = new Error(`Request failed with status code ${response.status}`);
	err.response = { status: response.status, data };
	throw err;
};

const send = async (method, url, body, { params, headers, timeout = 30000 } = {}) => {
	const response = await fetch(withParams(url, params), {
		method,
		headers: { ...(body !== undefined && { "Content-Type": "application/json" }), ...headers },
		body: body === undefined ? undefined : JSON.stringify(body),
		signal: AbortSignal.timeout(timeout),
	});
	const data = parse(await response.text());
	assertOk(response, data);
	return { status: response.status, data };
};

export const http = {
	get: (url, options) => send("GET", url, undefined, options),
	delete: (url, options) => send("DELETE", url, undefined, options),
	post: (url, body, options) => send("POST", url, body, options),
	put: (url, body, options) => send("PUT", url, body, options),
};
