package app.vibeanywhere.android;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;
import java.nio.ByteBuffer;
import java.util.Collections;

public final class QrDecoderTest {
    private static final String TEXT = "VIBE-SSH-1:{\"label\":\"测试主机\",\"target\":"
            + "{\"address\":\"example.com\",\"user\":\"dev\",\"port\":10001,\"key\":\"ssh-ed25519 "
            + "AAAAC3NzaC1lZDI1NTE5AAAAIKQ6Xp5l0+J4yM8PzRDmW6KGLAeQNm7FawxMSpuLr4sw\"}}";

    private static void checkFrame(QrDecoder qr, String content, int width, int height,
                                   int rotation, String expected) throws Exception {
        int stride = width + 16, offset = 13;
        int side = 400;
        BitMatrix symbol = new QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, side, side,
                Collections.singletonMap(EncodeHintType.CHARACTER_SET, "UTF-8"));
        ByteBuffer frame = ByteBuffer.allocateDirect(offset + stride * (height - 1) + width);
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                int a = x - (width - side) / 2, b = y - (height - side) / 2;
                for (int i = 0; i < rotation; i++) {
                    int next = side - b - 1;
                    b = a;
                    a = next;
                }
                boolean black = a >= 0 && b >= 0 && a < side && b < side && symbol.get(a, b);
                frame.put(offset + y * stride + x, (byte) (black ? 24 : 205));
            }
        }
        frame.position(offset);
        String decoded = qr.decode(frame.asReadOnlyBuffer(), width, height, stride);
        if (expected == null ? decoded != null : !expected.equals(decoded)) throw new AssertionError();
    }

    public static void main(String[] args) throws Exception {
        QrDecoder qr = new QrDecoder();
        for (int i = 0; i < 4; i++) checkFrame(qr, TEXT, 1280, 720, i, TEXT);
        checkFrame(qr, TEXT, 480, 640, 3, TEXT);
        checkFrame(qr, "https://example.org/", 640, 480, 0, null);
        checkFrame(qr, "VIBE-SSH-2:example", 640, 480, 0, "VIBE-SSH-2:example");
        checkFrame(qr, "VIBE-SSH-3:{}", 640, 480, 0, null);
        if (qr.decode(ByteBuffer.allocate(80), 640, 480, 640) != null) throw new AssertionError();
        System.out.println("QR decoding, rotation, padded Y rows, and unrelated-code rejection passed.");
    }
}
