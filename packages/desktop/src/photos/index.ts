/**
 * photos/ — 照片集的主进程部分：清点（scan_import_paths）、导入（import_photos，进度事件
 * photo-import-progress）、删除文件（remove_photo_album_files）、删几张照片（delete_photos）。main.ts import 本模块即注册命令。
 */

import './scan';
import './importJob';
import './remove';
import './delete';
import './fileAccess';
