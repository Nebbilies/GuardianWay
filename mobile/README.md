# GuardianWay Mobile

Ứng dụng Expo/React Native dành cho trải nghiệm mobile của GuardianWay. UI foundation dùng React Native primitives, semantic token và component riêng thay vì một UI kit tổng hợp.

## Chạy ứng dụng

```bash
npm install
npx expo start
```

Ứng dụng ưu tiên Android và iOS. Bản web được giữ để smoke-test nhanh component.

## Đăng nhập mobile

Sao chép `.env.example` thành `.env`, rồi đặt `EXPO_PUBLIC_API_URL` thành địa chỉ backend mà thiết bị hoặc emulator truy cập được. Backend local mặc định lắng nghe cổng `8000`; không dùng `localhost` trên thiết bị vật lý nếu backend chạy trên máy phát triển.

Đăng nhập hỗ trợ tài khoản `DRIVER` và `PARENT`. Refresh token được lưu qua SecureStore trên iOS/Android; access token chỉ giữ trong memory. Bản web chỉ dùng để kiểm tra giao diện và build, không lưu session bền vững.

## Đăng ký xe

Đặt `EXPO_PUBLIC_API_URL` thành URL gốc của backend, ví dụ `http://192.168.1.10:8000` (không thêm `/api`). Sau khi đăng nhập bằng tài khoản phụ huynh, mở tab **Đăng ký xe**. Tính năng có trong cả bản development và production.

Ứng dụng tải học sinh được liên kết, điểm phục vụ và đăng ký qua BL-061. Quyền xem và quyền gửi được kiểm tra riêng; chỉ học sinh đang hoạt động có `canRequest` mới xuất hiện trong form. Có thể chọn điểm hoặc nhập địa chỉ để trường xét duyệt. Mỗi đơn hỗ trợ tối đa 1.000 lượt theo ngày và chiều; một ngày cả hai chiều tính hai lượt.

Đăng ký được lưu trên backend và còn sau khi đăng xuất hoặc khởi động lại app. Danh sách tải lại khi quay về màn hình; dùng **Tải lại** để xem kết quả xét duyệt mới nhất từ web. Chi tiết luôn đọc lại API theo ID. Khi gửi lỗi, form giữ dữ liệu; nếu chưa nhận được xác nhận, kiểm tra danh sách trước khi gửi lại.

Để dùng dữ liệu thử, nạp seed theo [hướng dẫn ở gốc](../README.md). Đặt `DEMO_USER_PASSWORD` trước lần seed đầu. Tài khoản `parent-1.<schoolId>@demo.invalid` có quyền gửi; `parent-4.<schoolId>@demo.invalid` minh họa quyền xem không có quyền gửi. Các tài khoản phụ huynh thực cũng dùng cùng luồng, không phụ thuộc email demo.

Route `/fixtures` vẫn dành riêng cho xem dữ liệu mẫu trong development.

## Quy tắc UI

- Nguồn thiết kế: [`../DESIGN.md`](../DESIGN.md).
- Dùng `useTheme()` và token dùng chung; không đặt màu thương hiệu trực tiếp trong screen/component.
- Dùng `AppText`, `Screen`, `Stack` và component trong `src/components/ui`.
- Orange chỉ dành cho focus, selected marker và chi tiết nhấn. Primary action dùng Navy.
- Route `/design-system` và tab “Thành phần” chỉ tồn tại để kiểm thử trong development.
- Chỉ thêm form, bottom sheet, date picker hoặc thư viện chuyên dụng khi đã có workflow thực. Cài Expo-compatible package bằng `npx expo install`.

## Kiểm tra trước khi hoàn tất thay đổi

```bash
npm run lint
npx tsc --noEmit
npx expo-doctor
npx expo export --platform web
```
