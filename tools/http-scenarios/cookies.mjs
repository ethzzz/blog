function defaultPath(path) {
	const slash = path.lastIndexOf("/");
	return slash > 0 ? path.slice(0, slash) : "/";
}

export class Cookies {
	#entries = new Map();

	read(headers, url) {
		const host = url.hostname.toLowerCase();
		for (const value of headers.getSetCookie()) {
			const [pair, ...attributes] = value.split(";");
			const equals = pair.indexOf("=");
			if (equals <= 0) continue;
			const name = pair.slice(0, equals).trim();
			const content = pair.slice(equals + 1).trim();
			const options = new Map(attributes.map((part) => {
				const [key, ...rest] = part.trim().split("=");
				return [key.toLowerCase(), rest.join("=")];
			}));
			const domain = options.get("domain")?.toLowerCase().replace(/^\./, "");
			if (domain && domain !== host) continue;
			const secure = options.has("secure");
			if (secure && url.protocol !== "https:") continue;
			const declaredPath = options.get("path");
			const path = declaredPath?.startsWith("/") ? declaredPath : defaultPath(url.pathname);
			const maxAge = options.get("max-age");
			const expires = /^-?\d+$/.test(maxAge ?? "") ? Date.now() + Number(maxAge) * 1000 : Date.parse(options.get("expires"));
			const key = JSON.stringify([host, name, path]);
			if (expires <= Date.now()) this.#entries.delete(key);
			else this.#entries.set(key, { host, name, content, path, secure, expires });
		}
	}

	header(url) {
		const matching = [];
		for (const [key, item] of this.#entries) {
			if (item.expires <= Date.now()) {
				this.#entries.delete(key);
				continue;
			}
			if (item.host !== url.hostname.toLowerCase()) continue;
			if (item.secure && url.protocol !== "https:") continue;
			const prefix = item.path.endsWith("/") ? item.path : item.path + "/";
			if (url.pathname === item.path || url.pathname.startsWith(prefix)) matching.push(item);
		}
		return matching.sort((left, right) => right.path.length - left.path.length)
			.map(({ name, content }) => name + "=" + content).join("; ");
	}
}
