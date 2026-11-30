import AsyncStorage from '@react-native-async-storage/async-storage';
import React from 'react';
import { sourceEn } from './locales/en';
import { sourceZhHant } from './locales/zh-Hant';

export type Locale = 'en' | 'zh-Hans' | 'zh-Hant';
export type LocalePreference = 'system' | Locale;

type Messages = Record<string, string>;

const zhHans: Messages = {
  'common.cancel': '取消',
  'common.confirm': '确定',
  'common.done': '完成',
  'common.close': '关闭',
  'common.loading': '加载中…',

  'profile.title': '个人',
  'profile.edit': '编辑资料',
  'profile.projects': '我的项目',
  'profile.plans': '我的模板',
  'profile.favorites': '我的收藏',
  'profile.cloud': '云端',
  'profile.settings': '权限与设置',
  'profile.help': '使用帮助',
  'profile.about': '关于打光助手',
  'profile.syncNote': '登录或重新联网后自动下载云端项目、方案和收藏。本机新改动需联网后手动上传。',

  'settings.title': '权限与设置',
  'settings.account': '账号与安全',
  'settings.permissions': '设备权限',
  'settings.permissionsSummary': '{granted} 项已允许，{off} 项关闭',
  'settings.general': '通用与存储',
  'settings.language': '语言',
  'settings.cache': '本机缓存',
  'settings.cacheValue': '{size}',
  'settings.cacheClear': '清理',
  'settings.cacheDialog': '缓存共 {size}，清理不会影响项目和账号数据。',
  'settings.wifiOnly': '仅 Wi-Fi 上传',
  'settings.privacy': '隐私',
  'settings.privacyNotice': '隐私说明',
  'settings.exportData': '导出我的数据',
  'settings.openSettings': '打开系统设置',
  'settings.languageNote': '其他页面正在逐步适配多语言。',
  'settings.footer': '清理缓存不会删除本机项目和照片。退出登录前请检查待上传内容。',
  'settings.localCloud': '本机与云端',
  'settings.localSaved': '项目和方案已保存在本机',
  'settings.pending': '待上传：项目改动 {n} 项 · 方案/收藏资料 {plans} 组',
  'settings.lastUpload': '上次上传：{time}',
  'settings.upload': '上传到云端',
  'settings.uploading': '正在上传…',
  'settings.downloading': '正在读取云端项目…',
  'settings.uploadDone': '上传完成，已处理 {n} 项项目改动。',
  'settings.uploadFailed': '上传未完成，本机内容仍保留。',
  'settings.syncHint': '登录后自动下载云端项目、方案和收藏；本机新建或修改的项目可在“选择项目上传”中逐项上传。删除项目或方案会同步删除云端副本，离线删除在联网后继续。',
  'projects.cloudLoading': '正在自动加载云端项目，本机项目仍可使用。',
  'projects.sortNewest': '创建时间：最新',
  'projects.sortOldest': '创建时间：最早',
  'projects.createdAt': '创建于',
  'projects.refresh': '刷新云端项目',
  'projects.refreshing': '正在刷新…',
  'projects.refreshDone': '已更新 {n} 个项目。',
  'projects.upToDate': '已是最新。',
  'projects.refreshFailed': '刷新失败，请稍后重试。',
  'projects.cloudError': '云端项目暂时无法加载，稍后会自动重试。本机项目仍可使用。',
  'settings.conflicts': '需要处理的版本冲突',
  'settings.unknownProject': '布光项目',
  'settings.conflictHint': '另一台设备也修改了这个项目，请选择保留哪个版本。',
  'settings.keepLocal': '保留本机版本',
  'settings.useCloud': '使用云端版本',
  'settings.useCloudConfirm': '本机未上传的修改将不再作为当前版本。确认使用云端版本？',
  'settings.keepLocalDone': '已保留本机版本，请再次点击上传到云端。',
  'settings.useCloudDone': '已切换为云端版本，请再次点击上传以确认。',

  'language.system': '跟随系统',
  'language.en': 'English',
  'language.zhHans': '简体中文',
  'language.zhHant': '繁體中文',
  'language.title': '语言',

  'permissions.title': '设备权限',
  'permissions.camera.title': '相机与 AR',
  'permissions.camera.desc': '用于实时相机布光和空间定位。',
  'permissions.photos.title': '照片',
  'permissions.photos.desc': '用于导入图片、选择头像和保存导出结果。',
  'permissions.location.title': '定位（可选）',
  'permissions.location.desc': '只用于把地区文字填入资料，不保存精确坐标。',
  'permissions.notifications.title': '通知',
  'permissions.notifications.desc': '用于导出完成与账号异常提醒。',
  'permissions.state.granted': '已允许',
  'permissions.state.limited': '部分照片',
  'permissions.state.denied': '已关闭',
  'permissions.state.undetermined': '使用时询问',
  'permissions.state.unknown': '检测中',
  'permissions.hint.granted': '已授权，可在系统设置中关闭',
  'permissions.hint.denied': '已拒绝，点此前往系统设置',
  'permissions.hint.request': '点此授权',
  'permissions.note': '进入本页不会一次性弹出全部权限，只有你主动点按或实际使用对应功能时才会请求。',
  'permissions.why.title': '为什么需要这些权限',
  'permissions.why.body': '相机只在你主动进入布光时开启，照片只在你选择素材时读取。导入照片项目的原图与灯光数据仅在你点击“上传到云端”后传输。',

  'security.title': '账号与安全',
  'security.identity': '身份',
  'security.email': '邮箱',
  'security.accountType': '账号类型',
  'security.typeEmail': '邮箱账号',
  'security.typeGoogle': 'Google 账号',
  'security.changeEmail': '更换邮箱',
  'security.newEmail': '新邮箱地址',
  'security.changeEmailHint': '验证码会发送到新邮箱。一年最多更换 3 次，成功后需用新邮箱登录。',
  'security.changeEmailConfirm': '今年还有 {n}/3 次更换机会，确定要更换邮箱吗？',
  'security.goChange': '去更换',
  'security.changeShort': '更换',
  'security.emailInputTitle': '输入新邮箱',
  'security.emailCodeTitle': '输入验证码',
  'security.emailCodeHint': '验证码已发送到 {email}，10 分钟内有效。',
  'security.resend': '重新发送',
  'security.resendIn': '{n} 秒后可重新发送',
  'security.emailUpdated': '邮箱已更换为 {email}',
  'security.emailSend': '发送验证码',
  'security.emailConfirm': '确认更换',
  'security.emailChanged': '邮箱已更换',
  'security.emailRemaining': '今年还可更换 {n} 次',
  'security.library': '资料库',
  'security.libraryHint': '云端项目、方案与收藏登录后自动下载到本机；本机新修改需手动上传。历史备份仍可手动导入。',
  'security.backupLibrary': '上传方案与收藏',
  'security.backupDone': '个人方案与收藏已备份到云端。',
  'security.restoreLibrary': '导入历史方案备份',
  'security.signOutPending': '还有 {n} 项本机改动尚未上传。退出后需重新登录此账号才能在本机继续访问。',
  'security.restoreHint': '恢复会把备份导入为新的方案，不会覆盖现有内容。',
  'security.noBackups': '还没有云端备份。',
  'security.restoreDone': '已恢复 {n} 项。',
  'security.restoreSkipped': '这份备份之前已经恢复过。',
  'security.devices': '设备',
  'security.devicesHint': '最多 2 台设备同时登录；再登录新设备时，最早的一台会退出。',
  'security.password': '修改密码',
  'security.methods': '登录方式',
  'security.methodsValueEmail': '邮箱',
  'security.methodsBound': '{name} 已绑定',
  'security.methodsUnbound': '{name} 未绑定',
  'security.danger': '账号操作',
  'security.signOut': '退出登录',
  'security.delete': '注销账号',
  'security.deleting': '账号正在注销',
  'security.deletingHint': '剩余 {days} 天，到期后删除云端账号和数据。',
  'security.restore': '恢复账号',
  'security.signOutTitle': '退出登录？',
  'security.signOutBody': '退出后需要重新登录，云端资料不会删除。',
  'security.passwordHint': '通过注册邮箱收取验证码，再设置新密码。修改成功后需要重新登录。',
  'security.passwordSend': '发送验证码',
  'security.passwordConfirm': '确认修改',
  'security.passwordSent': '验证码已发送，请检查邮箱。',
  'security.deleteHint': '申请注销后会立即退出账号。7 天内重新登录可恢复；到期后云端账号和数据将被删除。',
  'security.deleteSend': '发送注销验证码',
  'security.deleteConfirm': '确认申请注销',
  'security.deleteConfirmBody': '确认后立即退出。7 天内重新登录可选择恢复账号；到期后云端数据会被删除。本机项目不会自动删除。',
  'security.codePlaceholder': '6 位邮箱验证码',
  'security.newPassword': '新密码：至少 8 位，含字母和数字',
  'security.confirmPassword': '再次输入新密码',
  'security.invalidCode': '请输入 6 位验证码。',
  'security.invalidPassword': '密码需要 8–128 位，并同时包含字母和数字。',
  'security.mismatch': '两次密码不一致。',
  'security.unknownEmail': '未获取到账号邮箱，请重新登录。',

  'cloud.title': '云端',
};

const zhHant: Messages = {
  ...zhHans,
  'profile.title': '個人',
  'profile.edit': '編輯資料',
  'profile.projects': '我的專案',
  'profile.plans': '我的範本',
  'profile.favorites': '我的收藏',
  'profile.cloud': '雲端',
  'profile.settings': '權限與設定',
  'profile.help': '使用說明',
  'profile.about': '關於打光助手',
  'profile.syncNote': '登入或重新連線後自動下載雲端專案、方案和收藏。本機新修改需連線後手動上傳。',

  'settings.title': '權限與設定',
  'settings.account': '帳號與安全',
  'settings.permissions': '裝置權限',
  'settings.permissionsSummary': '{granted} 項已允許，{off} 項關閉',
  'settings.general': '一般與儲存',
  'settings.language': '語言',
  'settings.cache': '本機快取',
  'settings.cacheClear': '清理',
  'settings.cacheDialog': '快取共 {size}，清理不會影響專案和帳號資料。',
  'settings.wifiOnly': '僅 Wi-Fi 上傳',
  'settings.privacy': '隱私',
  'settings.privacyNotice': '隱私說明',
  'settings.exportData': '匯出我的資料',
  'settings.openSettings': '開啟系統設定',
  'settings.languageNote': '其他頁面正在逐步支援多語言。',
  'settings.footer': '清理快取不會刪除本機專案和照片。登出前請檢查待上傳內容。',
  'settings.localCloud': '本機與雲端',
  'settings.localSaved': '專案和方案已儲存在本機',
  'settings.pending': '待上傳：專案修改 {n} 項 · 方案/收藏資料 {plans} 組',
  'settings.lastUpload': '上次上傳：{time}',
  'settings.upload': '上傳到雲端',
  'settings.uploading': '正在上傳…',
  'settings.downloading': '正在讀取雲端專案…',
  'settings.uploadDone': '上傳完成，已處理 {n} 項專案修改。',
  'settings.uploadFailed': '上傳未完成，本機內容仍保留。',
  'settings.syncHint': '登入或恢復連線後會自動下載雲端專案、方案和收藏。本機新修改需連線後手動上傳；歷史方案備份可在「帳號與安全」匯入。',
  'projects.cloudLoading': '正在自動載入雲端專案，本機專案仍可使用。',
  'projects.sortNewest': '建立時間：最新',
  'projects.sortOldest': '建立時間：最早',
  'projects.createdAt': '建立於',
  'projects.refresh': '重新整理雲端專案',
  'projects.refreshing': '正在重新整理…',
  'projects.refreshDone': '已更新 {n} 個專案。',
  'projects.upToDate': '已是最新。',
  'projects.refreshFailed': '重新整理失敗，請稍後再試。',
  'projects.cloudError': '雲端專案暫時無法載入，稍後會自動重試。本機專案仍可使用。',
  'settings.conflicts': '需要處理的版本衝突',
  'settings.unknownProject': '補光專案',
  'settings.conflictHint': '另一台裝置也修改了此專案，請選擇保留哪個版本。',
  'settings.keepLocal': '保留本機版本',
  'settings.useCloud': '使用雲端版本',
  'settings.useCloudConfirm': '本機未上傳的修改將不再作為目前版本。確定使用雲端版本？',
  'settings.keepLocalDone': '已保留本機版本，請再次點選上傳到雲端。',
  'settings.useCloudDone': '已切換為雲端版本，請再次點選上傳以確認。',

  'permissions.title': '裝置權限',
  'permissions.camera.desc': '用於即時相機補光與空間定位。',
  'permissions.photos.desc': '用於匯入圖片、選擇頭像和儲存匯出結果。',
  'permissions.location.desc': '只用於把地區文字填入資料，不儲存精確座標。',
  'permissions.notifications.desc': '用於匯出完成與帳號異常提醒。',
  'permissions.state.granted': '已允許',
  'permissions.state.limited': '部分照片',
  'permissions.state.denied': '已關閉',
  'permissions.state.undetermined': '使用時詢問',
  'permissions.state.unknown': '偵測中',
  'permissions.hint.granted': '已授權，可在系統設定中關閉',
  'permissions.hint.denied': '已拒絕，點此前往系統設定',
  'permissions.hint.request': '點此授權',
  'permissions.note': '進入本頁不會一次彈出全部權限，只有你主動點按或實際使用對應功能時才會請求。',
  'permissions.why.title': '為什麼需要這些權限',
  'permissions.why.body': '相機只在你主動進入補光時開啟，照片只在你選擇素材時讀取。匯入照片專案的原圖與燈光資料僅在你點選「上傳到雲端」後傳輸。',

  'security.title': '帳號與安全',
  'security.accountType': '帳號類型',
  'security.typeEmail': '電子郵件帳號',
  'security.changeEmail': '更換電子郵件',
  'security.newEmail': '新電子郵件位址',
  'security.changeEmailHint': '驗證碼會寄到新電子郵件。一年最多更換 3 次，成功後需用新電子郵件登入。',
  'security.changeEmailConfirm': '今年還有 {n}/3 次更換機會，確定要更換電子郵件嗎？',
  'security.goChange': '去更換',
  'security.changeShort': '更換',
  'security.emailInputTitle': '輸入新電子郵件',
  'security.emailCodeTitle': '輸入驗證碼',
  'security.emailCodeHint': '驗證碼已寄到 {email}，10 分鐘內有效。',
  'security.resend': '重新傳送',
  'security.resendIn': '{n} 秒後可重新傳送',
  'security.emailUpdated': '電子郵件已更換為 {email}',
  'security.emailSend': '傳送驗證碼',
  'security.emailConfirm': '確認更換',
  'security.emailChanged': '電子郵件已更換',
  'security.emailRemaining': '今年還可更換 {n} 次',
  'security.library': '資料庫',
  'security.libraryHint': '雲端專案、方案與收藏登入後自動下載到本機；本機新修改需手動上傳。歷史備份仍可手動匯入。',
  'security.backupLibrary': '上傳方案與收藏',
  'security.backupDone': '本機方案與收藏已上傳到雲端。',
  'security.restoreLibrary': '匯入歷史方案備份',
  'security.signOutPending': '還有 {n} 項本機修改尚未上傳。登出後需重新登入此帳號才能在本機繼續存取。',
  'security.restoreHint': '還原會把備份匯入為新的方案，不會覆蓋現有內容。',
  'security.noBackups': '還沒有雲端備份。',
  'security.restoreDone': '已還原 {n} 項。',
  'security.restoreSkipped': '這份備份之前已經還原過。',
  'security.devices': '裝置',
  'security.devicesHint': '最多 2 台裝置同時登入；再登入新裝置時，最早的一台會登出。',
  'security.password': '修改密碼',
  'security.methods': '登入方式',
  'security.methodsValueEmail': '電子郵件',
  'security.methodsBound': '{name} 已綁定',
  'security.methodsUnbound': '{name} 未綁定',
  'security.danger': '帳號操作',
  'security.signOut': '登出',
  'security.delete': '註銷帳號',
  'security.deleting': '帳號正在註銷',
  'security.deletingHint': '剩餘 {days} 天，到期後刪除雲端帳號和資料。',
  'security.restore': '恢復帳號',
  'security.signOutTitle': '登出？',
  'security.signOutBody': '登出後需要重新登入，雲端資料不會刪除。',
  'security.passwordHint': '透過註冊電子郵件收取驗證碼，再設定新密碼。修改成功後需要重新登入。',
  'security.passwordSend': '傳送驗證碼',
  'security.passwordConfirm': '確認修改',
  'security.passwordSent': '驗證碼已傳送，請檢查電子郵件。',
  'security.deleteHint': '申請註銷後會立即登出。7 天內重新登入可恢復；到期後雲端帳號和資料將被刪除。',
  'security.deleteSend': '傳送註銷驗證碼',
  'security.deleteConfirm': '確認申請註銷',
  'security.deleteConfirmBody': '確認後立即登出。7 天內重新登入可選擇恢復帳號；到期後雲端資料會被刪除。本機專案不會自動刪除。',
  'security.codePlaceholder': '6 位電子郵件驗證碼',
  'security.newPassword': '新密碼：至少 8 位，含字母和數字',
  'security.confirmPassword': '再次輸入新密碼',
  'security.invalidCode': '請輸入 6 位驗證碼。',
  'security.invalidPassword': '密碼需要 8–128 位，並同時包含字母和數字。',
  'security.mismatch': '兩次密碼不一致。',
  'security.unknownEmail': '未取得帳號電子郵件，請重新登入。',

  'cloud.title': '雲端',
  'settings.cacheValue': '{size}',
  'language.system': '跟隨系統',
};

const en: Messages = {
  'common.cancel': 'Cancel',
  'common.confirm': 'Confirm',
  'common.done': 'Done',
  'common.close': 'Close',
  'common.loading': 'Loading…',

  'profile.title': 'Me',
  'profile.edit': 'Edit profile',
  'profile.projects': 'My projects',
  'profile.plans': 'My templates',
  'profile.favorites': 'Favorites',
  'profile.cloud': 'Cloud',
  'profile.settings': 'Permissions & settings',
  'profile.help': 'Help',
  'profile.about': 'About LightStudio',
  'profile.syncNote': 'Cloud projects, presets and favorites download automatically after sign-in or reconnection. Upload new local changes manually when online.',

  'settings.title': 'Permissions & settings',
  'settings.account': 'Account & security',
  'settings.permissions': 'Device permissions',
  'settings.permissionsSummary': '{granted} allowed, {off} off',
  'settings.general': 'General & storage',
  'settings.language': 'Language',
  'settings.cache': 'Local cache',
  'settings.cacheValue': '{size}',
  'settings.cacheClear': 'Clear',
  'settings.cacheDialog': 'Cache is {size}. Clearing it does not affect projects or account data.',
  'settings.wifiOnly': 'Upload on Wi-Fi only',
  'settings.privacy': 'Privacy',
  'settings.privacyNotice': 'Privacy notice',
  'settings.exportData': 'Export my data',
  'settings.openSettings': 'Open system settings',
  'settings.languageNote': 'Other screens are being translated gradually.',
  'settings.footer': 'Clearing cache keeps local projects and photos. Check pending uploads before signing out.',
  'settings.localCloud': 'On device & cloud',
  'settings.localSaved': 'Projects and presets saved on this device',
  'settings.pending': 'Pending: {n} project changes · {plans} preset/favorites library',
  'settings.lastUpload': 'Last upload: {time}',
  'settings.upload': 'Upload to cloud',
  'settings.uploading': 'Uploading…',
  'settings.downloading': 'Loading cloud projects…',
  'settings.uploadDone': 'Upload complete. Processed {n} project changes.',
  'settings.uploadFailed': 'Upload incomplete. Local content is still saved.',
  'settings.syncHint': 'Cloud projects, presets and favorites download automatically after sign-in or reconnection. Upload new local changes manually when online; historical backups can still be imported in Account & security.',
  'projects.cloudLoading': 'Loading cloud projects automatically. Local projects remain available.',
  'projects.sortNewest': 'Created: newest',
  'projects.sortOldest': 'Created: oldest',
  'projects.createdAt': 'Created',
  'projects.refresh': 'Refresh cloud projects',
  'projects.refreshing': 'Refreshing…',
  'projects.refreshDone': 'Updated {n} projects.',
  'projects.upToDate': 'Already up to date.',
  'projects.refreshFailed': 'Refresh failed. Try again later.',
  'projects.cloudError': 'Cloud projects are temporarily unavailable. The app will retry automatically; local projects remain available.',
  'settings.conflicts': 'Project version conflicts',
  'settings.unknownProject': 'Lighting project',
  'settings.conflictHint': 'This project changed on another device. Choose which version to keep.',
  'settings.keepLocal': 'Keep this device',
  'settings.useCloud': 'Use cloud version',
  'settings.useCloudConfirm': 'Unsaved local changes will no longer be the current version. Use the cloud version?',
  'settings.keepLocalDone': 'Local version kept. Tap Upload to cloud again.',
  'settings.useCloudDone': 'Cloud version is current. Tap Upload again to confirm.',

  'language.system': 'Follow system',
  'language.en': 'English',
  'language.zhHans': '简体中文',
  'language.zhHant': '繁體中文',
  'language.title': 'Language',

  'permissions.title': 'Device permissions',
  'permissions.camera.title': 'Camera & AR',
  'permissions.camera.desc': 'Used for live camera relighting and spatial positioning.',
  'permissions.photos.title': 'Photos',
  'permissions.photos.desc': 'Used to import images, pick an avatar and save exports.',
  'permissions.location.title': 'Location (optional)',
  'permissions.location.desc': 'Only fills the region field in your profile; precise coordinates are never stored.',
  'permissions.notifications.title': 'Notifications',
  'permissions.notifications.desc': 'Used for export completion and account alerts.',
  'permissions.state.granted': 'Allowed',
  'permissions.state.limited': 'Limited',
  'permissions.state.denied': 'Off',
  'permissions.state.undetermined': 'Ask when used',
  'permissions.state.unknown': 'Checking',
  'permissions.hint.granted': 'Allowed — change it in system settings',
  'permissions.hint.denied': 'Denied — open system settings',
  'permissions.hint.request': 'Tap to allow',
  'permissions.note': 'This page never asks for everything at once. Permissions are requested only when you tap here or use the feature.',
  'permissions.why.title': 'Why these permissions',
  'permissions.why.body': 'The camera opens only when you start lighting. Photos are read when you select them. An imported project’s original photo and lighting data are sent only when you tap Upload to cloud.',

  'security.title': 'Account & security',
  'security.identity': 'Identity',
  'security.email': 'Email',
  'security.accountType': 'Account type',
  'security.typeEmail': 'Email account',
  'security.typeApple': 'Apple account',
  'security.typeGoogle': 'Google account',
  'security.changeEmail': 'Change email',
  'security.newEmail': 'New email address',
  'security.changeEmailHint': 'The code goes to the new address. Up to 3 changes per year; sign in with the new address afterwards.',
  'security.changeEmailConfirm': 'You can change your email {n}/3 times this year. Continue?',
  'security.goChange': 'Change',
  'security.changeShort': 'Change',
  'security.emailInputTitle': 'New email address',
  'security.emailCodeTitle': 'Enter the code',
  'security.emailCodeHint': 'Code sent to {email}; valid for 10 minutes.',
  'security.resend': 'Resend',
  'security.resendIn': 'Resend in {n}s',
  'security.emailUpdated': 'Email changed to {email}',
  'security.emailSend': 'Send code',
  'security.emailConfirm': 'Confirm change',
  'security.emailChanged': 'Email changed',
  'security.emailRemaining': '{n} changes left this year',
  'security.library': 'Library',
  'security.libraryHint': 'Cloud projects, presets and favorites download to this device after sign-in. Upload new local changes manually; historical backups can still be imported.',
  'security.backupLibrary': 'Upload presets & favorites',
  'security.backupDone': 'Local presets and favorites uploaded to cloud.',
  'security.restoreLibrary': 'Import historical preset backup',
  'security.signOutPending': '{n} local changes are not uploaded. Sign in to this account again to access them on this device.',
  'security.restoreHint': 'Restoring imports the backup as new presets; existing items are kept.',
  'security.noBackups': 'No cloud backups yet.',
  'security.restoreDone': 'Restored {n} items.',
  'security.restoreSkipped': 'This backup was already restored.',
  'security.devices': 'Devices',
  'security.devicesHint': 'Up to 2 devices signed in at once. Signing in on a new device signs out the oldest one.',
  'security.password': 'Change password',
  'security.methods': 'Sign-in methods',
  'security.methodsValueEmail': 'Email',
  'security.methodsBound': '{name} linked',
  'security.methodsUnbound': '{name} not linked',
  'security.danger': 'Account actions',
  'security.signOut': 'Sign out',
  'security.delete': 'Delete account',
  'security.deleting': 'Account is being deleted',
  'security.deletingHint': '{days} days left. The cloud account and data are removed when it ends.',
  'security.restore': 'Restore account',
  'security.signOutTitle': 'Sign out?',
  'security.signOutBody': 'You will need to sign in again. Cloud data is kept.',
  'security.passwordHint': 'Receive a code by email, then set a new password. You will need to sign in again.',
  'security.passwordSend': 'Send code',
  'security.passwordConfirm': 'Confirm change',
  'security.passwordSent': 'Code sent. Check your inbox.',
  'security.deleteHint': 'Requesting deletion signs you out immediately. Signing in within 7 days restores the account; after that the cloud account and data are removed.',
  'security.deleteSend': 'Send deletion code',
  'security.deleteConfirm': 'Request deletion',
  'security.deleteConfirmBody': 'You will be signed out immediately. Sign in within 7 days to restore the account. Local projects are not deleted.',
  'security.codePlaceholder': '6-digit email code',
  'security.newPassword': 'New password: 8+ chars with letters and numbers',
  'security.confirmPassword': 'Repeat new password',
  'security.invalidCode': 'Enter the 6-digit code.',
  'security.invalidPassword': 'Password must be 8–128 characters and include letters and digits.',
  'security.mismatch': 'Passwords do not match.',
  'security.unknownEmail': 'No account email available. Please sign in again.',

  'cloud.title': 'Cloud',
};

zhHans['security.current'] = '当前登录';
zhHant['security.current'] = '目前登入';
en['security.current'] = 'Current';

zhHans['settings.privacyBody'] =
  '实时相机画面不会自动上传。导入照片项目的原图和灯光数据先保存在本机，仅在你手动上传时传到云端。账号邮箱、昵称、头像等资料保存到云端账号；定位只用于填写地区文字，不保存精确坐标。';
zhHant['settings.privacyBody'] =
  '即時相機畫面不會自動上傳。匯入照片專案的原圖和燈光資料先儲存在本機，僅在你手動上傳時傳到雲端。帳號電子郵件、暱稱、頭像等資料儲存到雲端帳號；定位只用於填寫地區文字，不儲存精確座標。';
en['settings.privacyBody'] =
  'Live camera frames are not uploaded automatically. An imported project’s original photo and lighting data stay on this device until you upload manually. Email, nickname and avatar are stored in your cloud account. Location is used only to fill the region field, never precise coordinates.';

const dictionaries: Record<Locale, Messages> = { en, 'zh-Hans': zhHans, 'zh-Hant': zhHant };

export function normalizeLocale(value: string | undefined | null): Locale | null {
  if (!value) return null;
  const tag = value.replace('_', '-').toLowerCase();
  if (tag === 'en' || tag.startsWith('en-')) return 'en';
  if (tag === 'zh' || tag.startsWith('zh-hans') || tag === 'zh-cn' || tag === 'zh-sg') return 'zh-Hans';
  if (tag.startsWith('zh-hant') || tag === 'zh-tw' || tag === 'zh-hk' || tag === 'zh-mo') return 'zh-Hant';
  return null;
}

function systemLocale(): Locale {
  try {
    return normalizeLocale(Intl.DateTimeFormat().resolvedOptions().locale) ?? 'en';
  } catch {
    return 'en';
  }
}

export function resolveLocale(preference: LocalePreference): Locale {
  return preference === 'system' ? systemLocale() : preference;
}

type LocaleContextValue = {
  preference: LocalePreference;
  locale: Locale;
  ready: boolean;
  hasSavedPreference: boolean;
  languageConfirmedThisLaunch: boolean;
  setPreference: (next: LocalePreference) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
};

const LocaleContext = React.createContext<LocaleContextValue | null>(null);
const STORAGE_KEY = 'lightstudio.locale';

/**
 * 中文是默认语言：首次启动不跟随系统，避免英文设备上出现半翻译界面。
 * 用户可在设置里改成「跟随系统」或其他语言。
 */
const DEFAULT_PREFERENCE: LocalePreference = 'zh-Hans';

export function LocaleProvider({ children }: { children: React.ReactNode }) {
  const [preference, setPreferenceState] = React.useState<LocalePreference>(DEFAULT_PREFERENCE);
  const [ready, setReady] = React.useState(false);
  const [hasSavedPreference, setHasSavedPreference] = React.useState(false);
  const [languageConfirmedThisLaunch, setLanguageConfirmedThisLaunch] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    void AsyncStorage.getItem(STORAGE_KEY).then((stored) => {
      if (!active) return;
      if (stored === 'system' || stored === 'en' || stored === 'zh-Hans' || stored === 'zh-Hant') {
        setPreferenceState(stored);
        setHasSavedPreference(true);
      }
    }).catch(() => {}).finally(() => { if (active) setReady(true); });
    return () => {
      active = false;
    };
  }, []);

  const setPreference = React.useCallback((next: LocalePreference) => {
    setPreferenceState(next);
    setHasSavedPreference(true);
    setLanguageConfirmedThisLaunch(true);
    void AsyncStorage.setItem(STORAGE_KEY, next);
  }, []);

  const locale = resolveLocale(preference);
  const messages = dictionaries[locale];

  const t = React.useCallback(
    (key: string, params?: Record<string, string | number>) => {
      // 语义 key 走 messages；中文原文直接作为 key 走 source 词典，zh-Hans 原样返回。
      const template = messages[key] ?? (locale === 'en' ? sourceEn[key] : locale === 'zh-Hant' ? sourceZhHant[key] : undefined) ?? dictionaries['zh-Hans'][key] ?? key;
      if (!params) return template;
      return Object.entries(params).reduce((value, [name, replacement]) => value.replaceAll(`{${name}}`, String(replacement)), template);
    },
    [messages, locale],
  );

  const value = React.useMemo(() => ({ preference, locale, ready, hasSavedPreference, languageConfirmedThisLaunch, setPreference, t }), [preference, locale, ready, hasSavedPreference, languageConfirmedThisLaunch, setPreference, t]);
  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale() {
  const value = React.useContext(LocaleContext);
  if (!value) throw new Error('useLocale must be used inside LocaleProvider');
  return value;
}
