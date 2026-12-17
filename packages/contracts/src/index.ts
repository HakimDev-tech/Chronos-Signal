export interface HealthResponse {
  status: "ok";
  service: "chronos-api";
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
  };
}
