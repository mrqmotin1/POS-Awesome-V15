// @vitest-environment jsdom

import { defineComponent, h } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

import QzTrayDialog from "../src/posapp/components/navbar/QzTrayDialog.vue";
import * as qzTrayService from "../src/posapp/services/qzTray";

const toastShow = vi.hoisted(() => vi.fn());
const uiStoreState = vi.hoisted(() => ({
	posProfile: {
		value: {
			name: "Main POS",
			posa_qz_printer_name: "",
		},
	},
	setPosProfile: vi.fn((profile: Record<string, any>) => {
		uiStoreState.posProfile.value = profile;
	}),
}));

vi.mock("../src/posapp/stores/toastStore", () => ({
	useToastStore: () => ({
		show: toastShow,
	}),
}));

vi.mock("../src/posapp/stores/uiStore", () => ({
	useUIStore: () => uiStoreState,
}));

vi.mock("../src/posapp/services/qzTray", async () => {
	const { ref } = await import("vue");
	const selectedQzPrinter = ref("Counter Printer");

	return {
		checkQzCertificateOnce: vi.fn(async () => undefined),
		connectQzTray: vi.fn(async () => true),
		disconnectQzTray: vi.fn(async () => undefined),
		findQzPrinters: vi.fn(async () => ["Counter Printer"]),
		getQzCertificateDownload: vi.fn(async () => ({ pem: "", company: "" })),
		getQzCertificateFilename: vi.fn(() => "qz.pem"),
		setupQzCertificate: vi.fn(async () => ({ status: "created" })),
		qzCertReady: ref(false),
		qzCertStatus: ref("missing"),
		qzConnected: ref(true),
		qzConnecting: ref(false),
		qzPrinters: ref(["Counter Printer"]),
		qzReconnectPaused: ref(false),
		selectedQzPrinter,
		setSelectedQzPrinter: vi.fn((value: string) => {
			selectedQzPrinter.value = value;
		}),
	};
});

const offlineSigner = vi.hoisted(() => ({
	enabled: false,
	enableOfflineSigning: vi.fn(async () => {
		offlineSigner.enabled = true;
	}),
	disableOfflineSigning: vi.fn(async () => {
		offlineSigner.enabled = false;
	}),
	hasOfflineSigningKey: vi.fn(async () => offlineSigner.enabled),
}));

vi.mock("../src/posapp/services/qzOfflineSigner", () => ({
	enableOfflineSigning: offlineSigner.enableOfflineSigning,
	disableOfflineSigning: offlineSigner.disableOfflineSigning,
	hasOfflineSigningKey: offlineSigner.hasOfflineSigningKey,
}));

const BoxStub = defineComponent({
	setup(_, { slots }) {
		return () => h("div", {}, slots.default?.());
	},
});

const VDialogStub = defineComponent({
	props: {
		modelValue: {
			type: Boolean,
			default: false,
		},
	},
	setup(_, { slots }) {
		return () => h("div", {}, slots.default?.());
	},
});

const VSelectStub = defineComponent({
	name: "VSelectStub",
	props: {
		modelValue: {
			type: String,
			default: "",
		},
	},
	emits: ["update:modelValue"],
	setup(props, { emit, attrs }) {
		return () =>
			h("input", {
				"data-test": attrs["data-test"],
				value: props.modelValue ?? "",
				onInput: (event: Event) =>
					emit("update:modelValue", (event.target as HTMLInputElement).value),
			});
	},
});

const VBtnStub = defineComponent({
	name: "VBtnStub",
	props: {
		disabled: {
			type: Boolean,
			default: false,
		},
	},
	emits: ["click"],
	setup(props, { slots, attrs, emit }) {
		return () =>
			h(
				"button",
				{
					type: "button",
					disabled: props.disabled,
					"data-test": attrs["data-test"],
					onClick: () => emit("click"),
				},
				slots.default?.(),
			);
	},
});

const globalComponents = {
	VDialog: VDialogStub,
	VCard: BoxStub,
	VCardTitle: BoxStub,
	VCardText: BoxStub,
	VCardActions: BoxStub,
	VSpacer: BoxStub,
	VAlert: BoxStub,
	VDivider: BoxStub,
	VIcon: BoxStub,
	VBtn: VBtnStub,
	VSelect: VSelectStub,
};

const mountDialog = (props: Record<string, unknown> = {}) =>
	mount(QzTrayDialog, {
		props: {
			modelValue: true,
			...props,
		},
		global: {
			components: globalComponents,
		},
	});

describe("QzTrayDialog", () => {
	beforeEach(() => {
		(globalThis as any).__ = (value: string) => value;
		toastShow.mockReset();
		uiStoreState.posProfile.value = {
			name: "Main POS",
			posa_qz_printer_name: "",
		};
		uiStoreState.setPosProfile.mockClear();
		qzTrayService.qzConnected.value = true;
		qzTrayService.qzConnecting.value = false;
		qzTrayService.qzReconnectPaused.value = false;
		qzTrayService.qzPrinters.value = ["Counter Printer"];
		qzTrayService.selectedQzPrinter.value = "Counter Printer";
		vi.mocked(qzTrayService.setSelectedQzPrinter).mockClear();
		(globalThis as any).frappe = {
			call: vi.fn(async () => ({
				message: {
					name: "Main POS",
					posa_qz_printer_name: "Counter Printer",
				},
			})),
		};
		Object.assign(globalThis.navigator, {
			clipboard: {
				writeText: vi.fn(async () => undefined),
			},
		});
	});

	it("saves the selected printer as the POS Profile default", async () => {
		const wrapper = mountDialog();
		await flushPromises();

		await wrapper.get('[data-test="qz-save-profile-printer"]').trigger("click");

		expect((globalThis as any).frappe.call).toHaveBeenCalledWith({
			method: "frappe.client.set_value",
			args: {
				doctype: "POS Profile",
				name: "Main POS",
				fieldname: "posa_qz_printer_name",
				value: "Counter Printer",
			},
		});
		expect(uiStoreState.posProfile.value.posa_qz_printer_name).toBe("Counter Printer");
		expect(toastShow).toHaveBeenCalledWith(
			expect.objectContaining({
				color: "success",
			}),
		);
	});

	describe("offline silent print", () => {
		beforeEach(() => {
			offlineSigner.enabled = false;
			offlineSigner.enableOfflineSigning.mockClear();
			offlineSigner.disableOfflineSigning.mockClear();
			qzTrayService.qzCertReady.value = true;
		});

		it("offline-only mode shows just the Offline Silent Print section", async () => {
			const wrapper = mountDialog({ offlineOnly: true });
			await flushPromises();

			expect(wrapper.text()).toContain("Offline Silent Print");
			expect(wrapper.text()).not.toContain("Connect");
			expect(wrapper.text()).not.toContain("Generate Certificate");
			expect(wrapper.find('[data-test="qz-save-profile-printer"]').exists()).toBe(false);
			expect(wrapper.get('[data-test="qz-offline-signing-status"]').text()).toContain(
				"Not enabled on this terminal",
			);
			expect(wrapper.find('[data-test="qz-offline-signing-enable"]').exists()).toBe(true);
		});

		it("offline-only mode does not connect QZ or load printers when opened", async () => {
			const wrapper = mountDialog({ modelValue: false, offlineOnly: true });
			vi.mocked(qzTrayService.connectQzTray).mockClear();
			qzTrayService.qzConnected.value = false;

			await wrapper.setProps({ modelValue: true });
			await flushPromises();

			expect(qzTrayService.checkQzCertificateOnce).toHaveBeenCalled();
			expect(qzTrayService.connectQzTray).not.toHaveBeenCalled();
			expect(offlineSigner.hasOfflineSigningKey).toHaveBeenCalled();
		});

		it("lets any user enable it with the POS Profile and remove it on this terminal", async () => {
			const wrapper = mountDialog({ offlineOnly: true });
			await flushPromises();

			await wrapper.get('[data-test="qz-offline-signing-enable"]').trigger("click");
			await flushPromises();

			expect(offlineSigner.enableOfflineSigning).toHaveBeenCalledTimes(1);
			expect(offlineSigner.enableOfflineSigning).toHaveBeenCalledWith("Main POS");
			expect(wrapper.get('[data-test="qz-offline-signing-status"]').text()).toContain(
				"Enabled on this terminal",
			);

			await wrapper.get('[data-test="qz-offline-signing-disable"]').trigger("click");
			await flushPromises();

			expect(offlineSigner.disableOfflineSigning).toHaveBeenCalledTimes(1);
			expect(wrapper.find('[data-test="qz-offline-signing-disable"]').exists()).toBe(false);
		});
	});
});
