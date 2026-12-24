import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	disableOfflineSigning,
	enableOfflineSigning,
	hasOfflineSigningKey,
	resetOfflineSignerCache,
	signOffline,
	storeOfflineSigningKey,
} from "../src/posapp/services/qzOfflineSigner";

const ALGORITHM = {
	name: "RSASSA-PKCS1-v1_5",
	modulusLength: 2048,
	publicExponent: new Uint8Array([1, 0, 1]),
	hash: "SHA-512",
} as const;

function toBase64(buffer: ArrayBuffer) {
	return Buffer.from(new Uint8Array(buffer)).toString("base64");
}

async function makeServerKey() {
	const pair = await crypto.subtle.generateKey(ALGORITHM, true, ["sign", "verify"]);
	const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
	return { publicKey: pair.publicKey, pkcs8Base64: toBase64(pkcs8) };
}

async function verify(publicKey: CryptoKey, message: string, signatureBase64: string) {
	return crypto.subtle.verify(
		ALGORITHM.name,
		publicKey,
		Buffer.from(signatureBase64, "base64"),
		new TextEncoder().encode(message),
	);
}

describe("QZ offline signer", () => {
	beforeEach(async () => {
		resetOfflineSignerCache();
		await disableOfflineSigning();
		resetOfflineSignerCache();
	});

	it("signs like the server (RSA-PKCS1v15 SHA-512) after the key is stored", async () => {
		const { publicKey, pkcs8Base64 } = await makeServerKey();
		await storeOfflineSigningKey(pkcs8Base64);

		const message = "qz-request-to-sign 2026-11-20T10:00:00Z";
		const signature = await signOffline(message);

		expect(signature).toBeTruthy();
		expect(await verify(publicKey, message, signature as string)).toBe(true);
	});

	it("keeps the key in IndexedDB as non-extractable across reloads", async () => {
		const { publicKey, pkcs8Base64 } = await makeServerKey();
		await storeOfflineSigningKey(pkcs8Base64);
		resetOfflineSignerCache(); // simulate a page reload

		expect(await hasOfflineSigningKey()).toBe(true);
		const signature = await signOffline("after reload");
		expect(await verify(publicKey, "after reload", signature as string)).toBe(true);

		const stored = await new Promise<CryptoKey>((resolve, reject) => {
			const open = indexedDB.open("posa_qz_offline_signer", 1);
			open.onsuccess = () => {
				const request = open.result
					.transaction("keys", "readonly")
					.objectStore("keys")
					.get("qz_signing_key");
				request.onsuccess = () => {
					open.result.close();
					resolve(request.result);
				};
				request.onerror = () => reject(request.error);
			};
			open.onerror = () => reject(open.error);
		});
		expect(stored.extractable).toBe(false);
		await expect(crypto.subtle.exportKey("pkcs8", stored)).rejects.toThrow();
	});

	it("returns null without a key and after disabling", async () => {
		expect(await signOffline("nothing")).toBeNull();

		const { pkcs8Base64 } = await makeServerKey();
		await storeOfflineSigningKey(pkcs8Base64);
		await disableOfflineSigning();
		resetOfflineSignerCache();

		expect(await hasOfflineSigningKey()).toBe(false);
		expect(await signOffline("nothing")).toBeNull();
	});

	it("fetches the key for the terminal's POS Profile", async () => {
		const { pkcs8Base64 } = await makeServerKey();
		const call = vi.fn(async () => ({ message: pkcs8Base64 }));
		vi.stubGlobal("frappe", { call });

		await enableOfflineSigning("Counter - 2");

		expect(call).toHaveBeenCalledWith({
			method: "posawesome.posawesome.api.qz.get_offline_signing_key",
			args: { pos_profile: "Counter - 2" },
			silent: true,
		});
		expect(await hasOfflineSigningKey()).toBe(true);
		vi.unstubAllGlobals();
	});

	it("refuses to enable when the server has no key", async () => {
		vi.stubGlobal("frappe", { call: vi.fn(async () => ({ message: "" })) });
		await expect(enableOfflineSigning()).rejects.toThrow(/No QZ signing key/);
		expect(await hasOfflineSigningKey()).toBe(false);
		vi.unstubAllGlobals();
	});
});
