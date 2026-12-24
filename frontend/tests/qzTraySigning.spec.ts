// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	setCertificatePromise: vi.fn(),
	setSignaturePromise: vi.fn(),
	signOffline: vi.fn(async (_message: string) => "LOCAL-SIGNATURE" as string | null),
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

vi.mock("../src/posapp/services/qzOfflineSigner", () => ({
	signOffline: mocks.signOffline,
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

describe("qzTray signing", () => {
	beforeEach(() => {
		vi.resetModules();
		vi.clearAllMocks();
		window.localStorage.clear();
		setNavigatorOnline(true);
		delete (window as any).serverOnline;
		mocks.signOffline.mockResolvedValue("LOCAL-SIGNATURE");
	});

	afterEach(() => {
		setNavigatorOnline(true);
		delete (window as any).serverOnline;
	});

	it("signs on the server while online", async () => {
		const { certificate, sign } = await connectAndCapture(async ({ method }) => ({
			message: method.endsWith("get_certificate") ? "CERT-PEM" : "SERVER-SIGNATURE",
		}));

		expect(await certificate()).toBe("CERT-PEM");
		expect(await sign("payload")).toBe("SERVER-SIGNATURE");
		expect(mocks.signOffline).not.toHaveBeenCalled();
	});

	it("signs locally without calling the server when the browser is offline", async () => {
		const { sign } = await connectAndCapture(async () => ({ message: "SERVER-SIGNATURE" }));
		setNavigatorOnline(false);
		const frappeCall = (globalThis as any).frappe.call;
		frappeCall.mockClear();

		expect(await sign("payload")).toBe("LOCAL-SIGNATURE");
		expect(mocks.signOffline).toHaveBeenCalledWith("payload");
		expect(frappeCall).not.toHaveBeenCalled();
	});

	it("signs locally when the POS marked the server down", async () => {
		const { sign } = await connectAndCapture(async () => ({ message: "SERVER-SIGNATURE" }));
		(window as any).serverOnline = false;

		expect(await sign("payload")).toBe("LOCAL-SIGNATURE");
	});

	it("falls back to the local key when the server call fails", async () => {
		const { sign } = await connectAndCapture(async ({ method }) => {
			if (method.endsWith("sign_message")) throw new Error("502");
			return { message: "CERT-PEM" };
		});

		expect(await sign("payload")).toBe("LOCAL-SIGNATURE");
	});

	it("stays unsigned (QZ prompt) when there is no local key", async () => {
		mocks.signOffline.mockResolvedValue(null);
		const { sign } = await connectAndCapture(async () => ({ message: "" }));
		setNavigatorOnline(false);

		expect(await sign("payload")).toBeUndefined();
	});

	it("reuses the stored certificate offline and refreshes it online", async () => {
		const first = await connectAndCapture(async () => ({ message: "CERT-V1" }));
		expect(await first.certificate()).toBe("CERT-V1");

		// Page reload while offline: no server, certificate comes from localStorage.
		vi.resetModules();
		mocks.setCertificatePromise.mockClear();
		mocks.setSignaturePromise.mockClear();
		setNavigatorOnline(false);
		const offline = await connectAndCapture(async () => {
			throw new Error("offline");
		});
		expect(await offline.certificate()).toBe("CERT-V1");

		// Back online after the admin regenerated the certificate.
		vi.resetModules();
		mocks.setCertificatePromise.mockClear();
		mocks.setSignaturePromise.mockClear();
		setNavigatorOnline(true);
		const online = await connectAndCapture(async () => ({ message: "CERT-V2" }));
		expect(await online.certificate()).toBe("CERT-V2");
		expect(window.localStorage.getItem("posa_qz_certificate")).toBe("CERT-V2");
	});
});
