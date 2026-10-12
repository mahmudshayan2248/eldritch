%% CI proves the BEAM adapter can execute compiled Gleam and recover failures.
-module(eldritch_smoke).
-export([main/0]).

main() ->
    {ok, _Supervisor} = eldritch_supervisor:start_link(),
    Initial = eldritch_heart:status(),
    true = binary:match(Initial, <<"identity=eldritch-beam">>) =/= nomatch,
    Original = whereis(eldritch_heart),
    true = is_pid(Original),
    erlang:exit(Original, kill),
    timer:sleep(200),
    Restarted = whereis(eldritch_heart),
    true = is_pid(Restarted),
    true = Restarted =/= Original,
    Status = eldritch_heart:status(),
    true = binary:match(Status, <<"heartbeats=">>) =/= nomatch,
    io:format("OTP supervision and Gleam core smoke passed~n"),
    ok.
