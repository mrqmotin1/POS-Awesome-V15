// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	setCertificatePromise: vi.fn(),
	setSignaturePromise: vi.fn(),
}));

vi.mock("qz-tray", () => ({
	default: {
		websocket: {
			isActive: vi.fn(() => false),
			connect: vi.fn(async () => undefined),
			disconnect: vi.fn(async () => undefined),
			setClosedCallbacks: vi.fn(),
		},
		printers: { find: vi.fn(async () => []) },
		security: {
			setCertificatePromise: mocks.setCertificatePromise,
			setSignatureAlgorithm: vi.fn(),
			setSignaturePromise: mocks.setSignaturePromise,
		},
		configs: { create: vi.fn() },
		print: vi.fn(async () => undefined),
	},
}));

vi.mock("../src/posapp/stores/uiStore", () => ({
	useUIStore: () => ({ posProfile: { value: null } }),
}));

type Resolver = (value?: string) => void;

async function connectAndCapture(frappeCall: (args: any) => Promise<any>) {
	(globalThis as any).frappe = { call: vi.fn(frappeCall) };
	const qzTray = await import("../src/posapp/services/qzTray");
	await qzTray.connectQzTray({ userInitiated: true });
	const certificateFactory = mocks.setCertificatePromise.mock.calls[0][0] as (
		resolve: Resolver,
	) => void;
	const signatureFactory = mocks.setSignaturePromise.mock.calls[0][0] as (
		toSign: string,
	) => (resolve: Resolver) => void;
	const certificate = () => new Promise<string | undefined>((r) => certificateFactory(r));
	const sign = (message: string) =>
		new Promise<string | undefined>((r) => signatureFactory(message)(r));
	return { certificate, sign };
}

function setNavigatorOnline(value: boolean) {
	Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => value });
}

describe("QZ Tray request signing", () => {
	beforeEach(() => {
		vi.resetModules();
		mocks.setCertificatePromise.mockClear();
		mocks.setSignaturePromise.mockClear();
		window.localStorage.clear();
		setNavigatorOnline(true);
		delete (window as any).serverOnline;
	});

	afterEach(() => {
		delete (globalThis as any).frappe;
	});

	it("signs on the server while online", async () => {
		const { certificate, sign } = await connectAndCapture(async ({ method }) => ({
			message: method.endsWith("get_certificate") ? "CERT" : "SERVER-SIGNATURE",
		}));

		expect(await certificate()).toBe("CERT");
		expect(await sign("payload")).toBe("SERVER-SIGNATURE");
	});

	it("sends offline requests unsigned without calling the server, so QZ asks to Allow", async () => {
		const frappeCall = vi.fn(async () => ({ message: "SERVER-SIGNATURE" }));
		const { sign } = await connectAndCapture(frappeCall);
		frappeCall.mockClear();

		setNavigatorOnline(false);
		expect(await sign("payload")).toBeUndefined();

		setNavigatorOnline(true);
		(window as any).serverOnline = false;
		expect(await sign("payload")).toBeUndefined();

		expect(frappeCall).not.toHaveBeenCalled();
	});

	it("connects anonymously after an offline reload", async () => {
		const frappeCall = vi.fn(async () => ({ message: "CERT" }));
		setNavigatorOnline(false);
		const { certificate } = await connectAndCapture(frappeCall);

		expect(await certificate()).toBeUndefined();
		expect(frappeCall).not.toHaveBeenCalled();
	});

	it("sends the request unsigned when online signing fails", async () => {
		const { sign } = await connectAndCapture(async ({ method }) => {
			if (method.endsWith("sign_message")) throw new Error("500");
			return { message: "CERT" };
		});

		expect(await sign("payload")).toBeUndefined();
	});
});
