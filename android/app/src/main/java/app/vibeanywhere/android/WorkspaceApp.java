package app.vibeanywhere.android;

import android.app.Application;
import android.content.res.Configuration;

/** Initialize before either the SSH service or an activity can post UI text. */
public final class WorkspaceApp extends Application {
    @Override public void onCreate() {
        super.onCreate();
        configure(getResources().getConfiguration());
    }

    @Override public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        configure(config);
    }

    private void configure(Configuration config) {
        String choice = getSharedPreferences("workspace-display", MODE_PRIVATE).getString("language", "system");
        Ui.configure(choice, config.getLocales().get(0).getLanguage());
    }
}
