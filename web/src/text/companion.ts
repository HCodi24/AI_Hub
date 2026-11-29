export type CompanionPersonality = 'cute' | 'energetic' | 'calm' | 'playful';

export const companionPersonalities: readonly CompanionPersonality[] = [
  'cute',
  'energetic',
  'calm',
  'playful',
] as const;

// Vietnamese reaction lines for the companion pet.
export const companionText = {
  remembered: 'Đã nhớ rồi!',
  done: 'Xong rồi nè!',
  doneQuick: 'Nhanh ghê, xong rồi nè!',
  doneLong: 'Phù, cuối cùng cũng xong!',
  question: 'Bạn ơi, cần bạn trả lời!',
  error: 'Ôi, có lỗi rồi…',
  greet: 'Chào bạn!',
  sent: 'Gửi đi nào!',
  stopped: 'Đã dừng.',
  newChat: 'Bắt đầu nào!',
  switchChat: 'Ồ, chuyện khác rồi!',
  deleted: 'Tạm biệt nhé…',
  attached: 'Nhận được rồi!',
  welcomeBack: 'Lâu rồi mới gặp!',
  refocus: 'Bạn quay lại rồi!',
  dizzy: 'Chóng mặt quá…',
  themeChanged: 'Màu mới đẹp ghê!',
  squeezed: 'Ôi, chật quá!',
} as const;

// Vietnamese status lines for persistent companion modes.
export const companionModeText = {
  typing: 'Đang nghe bạn gõ…',
  thinking: 'Đang suy nghĩ…',
  working: 'Đang làm việc…',
} as const;

// Vietnamese reaction lines grouped by companion personality.
export const companionTextByPersonality: Record<
  CompanionPersonality,
  Record<keyof typeof companionText, string>
> = {
  cute: companionText,
  energetic: {
    remembered: 'Ghi nhớ ngay!',
    done: 'Tuyệt vời, xong luôn!',
    doneQuick: 'Nhanh như chớp, xong ngay!',
    doneLong: 'Chinh phục xong rồi, đỉnh!',
    question: 'Chờ bạn chốt nè!',
    error: 'Ái chà, gặp lỗi rồi!',
    greet: 'Chào bạn, chiến thôi!',
    sent: 'Phóng đi ngay!',
    stopped: 'Phanh gấp thành công!',
    newChat: 'Mở màn mới nào!',
    switchChat: 'Chuyển kèo ngay!',
    deleted: 'Dọn gọn luôn!',
    attached: 'Bắt gọn tệp rồi!',
    welcomeBack: 'Chào mừng trở lại!',
    refocus: 'Sẵn sàng tiếp tục!',
    dizzy: 'Ui, xoay nhanh quá!',
    themeChanged: 'Giao diện mới cực chất!',
    squeezed: 'Né nhanh kẻo kẹt!',
  },
  calm: {
    remembered: 'Đã ghi nhận.',
    done: 'Đã xong.',
    doneQuick: 'Xong rất nhanh.',
    doneLong: 'Cuối cùng đã hoàn tất.',
    question: 'Cần bạn xác nhận.',
    error: 'Có lỗi, để xem lại.',
    greet: 'Xin chào.',
    sent: 'Đã gửi.',
    stopped: 'Đã dừng tác vụ.',
    newChat: 'Cuộc trò chuyện mới.',
    switchChat: 'Đã chuyển hội thoại.',
    deleted: 'Đã xóa.',
    attached: 'Đã nhận tệp.',
    welcomeBack: 'Rất vui gặp lại.',
    refocus: 'Tiếp tục nhé.',
    dizzy: 'Chậm lại một chút.',
    themeChanged: 'Đã đổi giao diện.',
    squeezed: 'Để tôi nhường chỗ.',
  },
  playful: {
    remembered: 'Cất kỹ vào não rồi nhé!',
    done: 'Xong xuôi, dễ ợt!',
    doneQuick: 'Ủa, mới chớp mắt đã xong!',
    doneLong: 'Ối chà, dài mà cũng xong!',
    question: 'Ơ kìa, chọn đi chứ!',
    error: 'Ối giời, trượt chân rồi…',
    greet: 'Hú hà, chào bạn!',
    sent: 'Bay vèo đi rồi!',
    stopped: 'Ủa, thắng lại liền!',
    newChat: 'Đổi gió xíu nào!',
    switchChat: 'Nhảy sang chuyện này hả?',
    deleted: 'Biến mất không dấu vết!',
    attached: 'Ôm gọn món này rồi!',
    welcomeBack: 'Đi đâu giờ mới về thế?',
    refocus: 'A ha, bắt gặp quay lại rồi!',
    dizzy: 'Khoan, đầu quay mòng mòng…',
    themeChanged: 'Lên đồ mới trông oách ghê!',
    squeezed: 'Hehe, chật quá trời!',
  },
};

// Vietnamese persistent mode lines grouped by companion personality.
export const companionModeTextByPersonality: Record<
  CompanionPersonality,
  Record<keyof typeof companionModeText, string>
> = {
  cute: companionModeText,
  energetic: {
    typing: 'Gõ tiếp đi nào…',
    thinking: 'Đang nghĩ siêu tốc…',
    working: 'Làm nhanh nào!',
  },
  calm: {
    typing: 'Đang lắng nghe…',
    thinking: 'Đang phân tích…',
    working: 'Đang xử lý…',
  },
  playful: {
    typing: 'Đang hóng bạn gõ nè…',
    thinking: 'Để vắt óc nghĩ xem…',
    working: 'Đang trổ tài đây…',
  },
};

const personalityLabels: Record<CompanionPersonality, string> = {
  cute: 'Dễ thương',
  energetic: 'Năng động',
  calm: 'Điềm tĩnh',
  playful: 'Tinh nghịch',
};

// Vietnamese labels and hints for companion pet settings.
export const companionSettingsText = {
  title: 'Linh vật đồng hành',
  enable: 'Hiện linh vật trong khung chat',
  enableHint: 'Linh vật nhỏ đứng trên ô nhập và phản ứng theo hoạt động của bạn.',
  gaze: 'Mắt nhìn theo con trỏ',
  gazeHint: 'Mắt hướng về vị trí con trỏ khi bạn gõ.',
  bubbles: 'Bong bóng thoại',
  bubblesHint: 'Hiện lời nói ngắn khi linh vật phản ứng.',
  personality: 'Tính cách',
  personalityHint: 'Quyết định giọng nói và nhịp di chuyển của linh vật.',
  personalityLabels,
} as const;

// Vietnamese labels for the companion pet context menu.
export const companionMenuText = {
  title: 'Linh vật',
  bubbles: 'Bong bóng thoại',
  gaze: 'Mắt nhìn theo con trỏ',
  personality: 'Tính cách',
  close: 'Đóng menu',
  label: 'Menu linh vật',
} as const;
