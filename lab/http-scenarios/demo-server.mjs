import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

export async function startDemo() {
	const tokens = new Map();
	let registration = null;

	const server = createServer(async (request, response) => {
		function send(status, data, headers = {}) {
			response.writeHead(status, { "Content-Type": "application/json", ...headers });
			response.end(data === undefined ? undefined : JSON.stringify(data));
		}

		const path = request.url;
		const method = request.method;
		if (method === "POST" && path === "/session") {
			try {
				request.setEncoding("utf8");
				let body = "";
				for await (const chunk of request) {
					body += chunk;
					if (body.length > 2048) {
						send(413, { error: "body_too_large" });
						return;
					}
				}
				const { username, password } = JSON.parse(body);
				if (!["ada", "ben"].includes(username) || password !== "demo-pass") {
					send(401, { error: "invalid_credentials" });
					return;
				}
				const token = randomUUID();
				tokens.set(token, username);
				send(204, undefined, { "Set-Cookie": "sid=" + token + "; Path=/api; HttpOnly" });
			} catch {
				send(400, { error: "invalid_request" });
			}
			return;
		}

		const token = /(?:^|;\s*)sid=([^;]+)/.exec(request.headers.cookie ?? "")?.[1];
		const user = tokens.get(token);
		if (!user) {
			send(401, { error: "login_required" });
			return;
		}
		if (method === "GET" && path === "/api/me") {
			send(200, { username: user });
			return;
		}
		if (method === "GET" && path === "/api/seats") {
			send(200, { remaining: Number(registration === null) });
			return;
		}
		if (method === "POST" && path === "/api/registrations") {
			if (registration) send(409, { error: "no_seats" });
			else {
				registration = { id: randomUUID(), owner: user };
				send(201, registration);
			}
			return;
		}
		if (!registration || path !== "/api/registrations/" + registration.id) {
			send(404, { error: "not_found" });
		} else if (registration.owner !== user) {
			send(403, { error: "not_owner" });
		} else if (method === "GET") {
			send(200, registration);
		} else if (method === "DELETE") {
			registration = null;
			send(204);
		} else {
			send(405, { error: "method_not_allowed" });
		}
	});

	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	return {
		baseUrl: "http://127.0.0.1:" + server.address().port,
		close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
	};
}
