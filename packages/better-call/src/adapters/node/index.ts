import type { IncomingMessage, ServerResponse } from "node:http";
import type { Router } from "../../router.js";
import { isAPIError } from "../../utils";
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

const shouldCloseUnreadOversize = (
	req: IncomingMessage,
	response?: Response,
	error?: unknown,
) => {
	if (kNodeBodyCancelled in req) {
		return true;
	}
	if (req.complete || req.destroyed) {
		return false;
	}
	if (response?.status === 413) {
		return true;
	}
	return isAPIError(error) && error.statusCode === 413;
};

const closeUnreadOversizeBody = (req: IncomingMessage, res: ServerResponse) => {
	if (req.destroyed) {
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
			const closeUnread = shouldCloseUnreadOversize(req, response);
			if (closeUnread && !res.headersSent) {
				res.setHeader("Connection", "close");
			}
			await setResponse(res, response);
			if (closeUnread) {
				closeUnreadOversizeBody(req, res);
			}
			return;
		} catch (error) {
			const closeUnread = shouldCloseUnreadOversize(req, undefined, error);
			if (closeUnread && !res.headersSent) {
				res.setHeader("Connection", "close");
			}
			if (typeof next === "function") {
				if (closeUnread) {
					closeUnreadOversizeBody(req, res);
				}
				next(error);
				return;
			}
			console.error(`# SERVER_ERROR: `, error);
			if (res.headersSent) {
				res.destroy();
			} else {
				res.writeHead(500).end();
			}
			if (closeUnread) {
				closeUnreadOversizeBody(req, res);
			}
		}
	};
}

export { getRequest, setResponse };
