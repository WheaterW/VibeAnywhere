package app.vibeanywhere.android;

import com.jcraft.jsch.JSchAlgoNegoFailException;
import com.jcraft.jsch.JSchException;
import com.jcraft.jsch.JSchHostKeyException;
import java.io.EOFException;
import java.io.IOException;
import java.net.ConnectException;
import java.net.NoRouteToHostException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.util.Locale;

/** Only transport errors may try the alternate address. Never switch on a failed identity check. */
final class ConnectionFailure {
    final String message;
    final boolean transport;
    private final boolean permanent;

    private ConnectionFailure(String message, boolean transport, boolean permanent) {
        this.message = message;
        this.transport = transport;
        this.permanent = permanent;
    }

    boolean shouldReconnect(boolean previouslyConnected, boolean networkAvailable, int retries) {
        return !permanent && (previouslyConnected || transport && (!networkAvailable || retries < 3));
    }

    static ConnectionFailure from(Exception failure) {
        String detail = failure.getMessage();
        if (detail == null) detail = failure.getClass().getSimpleName();
        boolean jump = detail.startsWith("跳板") || detail.startsWith("Jump host");
        String host = jump ? Ui.text("跳板机") : Ui.text("目标主机");
        String message = detail.toLowerCase(Locale.ROOT);
        Throwable network = null;
        for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
            if (cause instanceof JSchHostKeyException) {
                return new ConnectionFailure(host + Ui.text("的 SSH 公钥与预设不符，已拒绝连接。请通过可信渠道核验主机身份。"), false, true);
            }
            if (cause instanceof JSchAlgoNegoFailException) {
                return new ConnectionFailure(host + Ui.text("无法协商 SSH 算法，请核对主机公钥类型及服务器支持的算法。"), false, true);
            }
            if (cause instanceof IOException) network = cause;
        }
        if (message.contains("auth fail") || message.contains("auth cancel")) {
            return new ConnectionFailure(jump
                    ? Ui.text("跳板机认证失败，请核对用户名和跳板授权行。")
                    : Ui.text("目标主机认证失败，请核对用户名，并在设置中点「授权」后执行手机授权命令。"), false, true);
        }
        if (message.contains("hostkey") || message.contains("host key")) {
            return new ConnectionFailure(host + Ui.text("的 SSH 公钥校验失败，请核对已验证的主机公钥。"), false, true);
        }
        if (network instanceof UnknownHostException)
            return new ConnectionFailure(Ui.text("无法解析") + host + Ui.text("地址，请检查主机名、DNS 和网络。"), true, false);
        if (network instanceof SocketTimeoutException || message.contains("timeout") || message.contains("timed out"))
            return new ConnectionFailure(host + Ui.text("连接超时，请检查网络、SSH 地址和端口。"), true, false);
        if (network instanceof NoRouteToHostException || network instanceof ConnectException)
            return new ConnectionFailure(Ui.text("无法连接") + host + Ui.text("，请检查网络、SSH 地址、端口和服务状态。"), true, false);
        boolean transport = network instanceof SocketException || network instanceof EOFException
                || network != null && failure instanceof JSchException;
        return new ConnectionFailure(Ui.text("连接失败 · ") + detail, transport, false);
    }
}
