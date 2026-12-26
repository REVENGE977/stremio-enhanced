import { ipcRenderer } from "electron";
import { showPromptModal } from "../../components/prompt-modal/promptModal";
import { ENHANCED_API } from "../../constants";

export const alertAPI = {
    showAlert: (alertType: string, title: string, message: string, buttons: string[]) => {
        return ipcRenderer.invoke(ENHANCED_API.SHOW_ALERT, alertType, title, message, buttons);
    },
    showPrompt: (promptId: string, title: string, message: string, defaultValue: string = ""): Promise<string | null> => {
        return showPromptModal(promptId, title, message, defaultValue);
    },
};
