run "output_is_ok" {
  command = plan

  assert {
    condition     = output.canary == "ok"
    error_message = "The canary output must be \"ok\"."
  }
}
