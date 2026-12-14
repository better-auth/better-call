import type { IncomingMessage, ServerResponse } from "node:http";
import type { Router } from "../../router.js";
import { getRequest, kNodeBodyCancelled, setResponse } from "./request";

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

const closeCancelledNodeBody = (req: IncomingMessage, res: ServerResponse) => {
	if (!(kNodeBodyCancelled in req) || req.destroyed) {
		return;
	}
	const destroy = () => {
		if (!req.destroyed) {
			req.destroy();
		}
	};
	if (res.writableFinished) {
		destroy();
	} else {
		res.once("finish", destroy);
		res.once("close", destroy);
	}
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
			if (kNodeBodyCancelled in req) {
				res.setHeader("Connection", "close");
			}
			await setResponse(res, response);
			closeCancelledNodeBody(req, res);
			return;
		} catch (error) {
			if (kNodeBodyCancelled in req && !res.headersSent) {
				res.setHeader("Connection", "close");
			}
			if (typeof next === "function") {
				closeCancelledNodeBody(req, res);
				next(error);
				return;
			}
			console.error(`# SERVER_ERROR: `, error);
			if (res.headersSent) {
				res.destroy();
			} else {
				res.writeHead(500).end();
			}
			closeCancelledNodeBody(req, res);
		}
	};
}

export { getRequest, setResponse };
