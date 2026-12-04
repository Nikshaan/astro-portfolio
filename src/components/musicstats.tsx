import { memo } from "react";
import MusicCharts from "./musiccharts";
import { useMusicStatsLive } from "../hooks/useMusicStatsLive";
import { retryMusicStats } from "../utils/musicStatsClient";
import LoadError from "./LoadError";
import {
  MUSIC_STATS_SHELL,
  MUSIC_STATS_UPPER,
  MusicStatsLoadingShell,
} from "./musicStatsLoadingShell";

export default memo(function MusicStatsClient() {
  const { data, loading, error } = useMusicStatsLive();

  if (loading && !data) {
    return <MusicStatsLoadingShell />;
  }

  if (error && !data) {
    return (
      <div
        className={`${MUSIC_STATS_SHELL} shrink-0 items-center justify-center`}
      >
        <LoadError what="music stats" onRetry={retryMusicStats} />
      </div>
    );
  }

  if (!data) {
    return (
      <div
        className={`${MUSIC_STATS_SHELL} shrink-0 items-center justify-center`}
      >
        <div className="type-body-sm text-[var(--text-tertiary)]">No data available</div>
      </div>
    );
  }

  const bgStyle: React.CSSProperties = data.topArtistImageUrl
    ? {
        backgroundImage: `linear-gradient(rgba(0,0,0,0.72), rgba(0,0,0,0.72)), url(${data.topArtistImageUrl})`,
        backgroundSize: "cover",
        backgroundPosition: "center",
        borderRadius: "1.25rem",
        transition: "background-image 0.4s ease",
      }
    : {};

  return (
    <div className={MUSIC_STATS_SHELL}>
      <div
        className={`${MUSIC_STATS_UPPER} shrink-0 items-center md:items-start`}
        style={bgStyle}
      >
        <div className="w-full text-center">
          <p className="type-stats-label mb-3 text-center text-white">
            Total music scrobbles
          </p>
          <div className="flex w-full flex-col items-center gap-2 type-body-sm">
            <p>
              <span className="font-bold text-white">
                Play count:
              </span>{" "}
              <span className="!text-white [html[data-theme=light]_&]:!text-white">
                {data.upperStatsArray[0]?.toLocaleString()}
              </span>
            </p>
            <p>
              <span className="font-bold text-white">
                Track count:
              </span>{" "}
              <span className="!text-white [html[data-theme=light]_&]:!text-white">
                {data.upperStatsArray[1]?.toLocaleString()}
              </span>
            </p>
            <p>
              <span className="font-bold text-white">
                Artist count:
              </span>{" "}
              <span className="!text-white [html[data-theme=light]_&]:!text-white">
                {data.upperStatsArray[2]?.toLocaleString()}
              </span>
            </p>
            <p>
              <span className="font-bold text-white">
                Album count:
              </span>{" "}
              <span className="!text-white [html[data-theme=light]_&]:!text-white">
                {data.upperStatsArray[3]?.toLocaleString()}
              </span>
            </p>
          </div>
        </div>

        <div className="w-full text-center">
          <p className="type-stats-label mb-3 text-center text-white">
            Top artists - last 7 days
          </p>
          <div className="type-body-sm">
            {data.artistsInfo.length > 0 ? (
              data.artistsInfo.map((artist, index) => (
                <div
                  key={index}
                  className="flex flex-col sm:flex-row justify-center items-center h-full w-full gap-1 sm:gap-2 mb-2"
                >
                  <div className="flex gap-2">
                    <p className="font-bold text-white">
                      {artist.name}
                    </p>
                    <p className="!text-white [html[data-theme=light]_&]:!text-white">
                      plays: {artist.count}
                    </p>
                  </div>
                </div>
              ))
            ) : (
              <div className="flex items-center justify-center h-full">
                <p className="!text-white opacity-90 type-caption italic [html[data-theme=light]_&]:!text-white">
                  No recent listening data available
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1" aria-hidden />

      <div className="flex h-[180px] w-full shrink-0 flex-col lg:h-[250px]">
        <p className="type-stats-label mb-3 text-center text-[var(--text-primary)]">
          Daily music scrobbles
        </p>
        <div className="min-h-0 w-full flex-1 select-none">
          <MusicCharts
            key={data.weeklyScrobbles
              .map((day) => `${day.name}:${day.scrobbles}`)
              .join("|")}
            data={data.weeklyScrobbles}
          />
        </div>
      </div>
    </div>
  );
});
