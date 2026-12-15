import type { IncomingMessage, ServerResponse } from "node:http";
import type { Router } from "../../router.js";
import { closeUnreadNodeRequest, getRequest, setResponse } from "./request";

const getProtocol = (req: IncomingMessage): "http" | "https" => {
	const raw = req.headers["x-forwarded-proto"];
	const header = Array.isArray(raw) ? raw[0] : raw;
	const forwarded = header?.split(",")[0]?.trim().toLowerCase();
	if (forwarded === "http" || forwarded === "https") {
		return forwarded;
	}
	return (req.socket as { encrypted?: boolean } | undefined)?.encrypted
		? "https"
		: "http";
};

export function toNodeHandler(handler: Router["handler"]) {
	return async (
		req: IncomingMessage,
		res: ServerResponse,
		next?: (error?: unknown) => void,
	) => {
		let request: Request;
		try {
			const protocol = getProtocol(req);
			const base = `${protocol}://${req.headers[":authority"] || req.headers.host}`;
			request = getRequest({ base, request: req });
		} catch {
			res.writeHead(400).end();
			return;
		}
		try {
			const response = await handler(request);
			await setResponse(res, response);
			return;
		} catch (error) {
			closeUnreadNodeRequest(req, res);
			if (typeof next === "function") {
				next(error);
				return;
			}
			console.error(`# SERVER_ERROR: `, error);
			if (res.headersSent) {
				res.destroy();
			} else {
				res.writeHead(500).end();
			}
		}
	};
}

export { getRequest, setResponse };
