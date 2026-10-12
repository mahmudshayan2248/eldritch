/// An explicit permission boundary. The core never decides to execute arbitrary code.

pub type Intent {
  Observe
  Archive
  Experiment
  Publish
  ModifyRuntime
  ConnectNewHost
}

pub type Verdict {
  Allowed
  NeedsApproval
  Denied
}

pub fn adjudicate(intent: Intent, owner_approved: Bool) -> Verdict {
  case intent {
    Observe -> Allowed
    Archive -> Allowed
    Experiment -> Allowed
    Publish -> case owner_approved {
      True -> Allowed
      False -> NeedsApproval
    }
    ModifyRuntime -> case owner_approved {
      True -> Allowed
      False -> NeedsApproval
    }
    ConnectNewHost -> case owner_approved {
      True -> Allowed
      False -> NeedsApproval
    }
  }
}

/// The host also validates actual URL and IP addresses before network requests.
pub fn permit_command(command: String, owner_approved: Bool) -> Bool {
  let intent = case command {
    "heartbeat" -> Ok(Archive)
    "observe" -> Ok(Observe)
    "experiment" -> Ok(Experiment)
    "publish" -> Ok(Publish)
    "modify" -> Ok(ModifyRuntime)
    "connect_host" -> Ok(ConnectNewHost)
    _ -> Error(Nil)
  }
  case intent {
    Error(_) -> False
    Ok(value) -> adjudicate(value, owner_approved) == Allowed
  }
}
