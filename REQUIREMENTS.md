# NASA Space Apps challenge traceability

| ID | Requirement | Ember Atlas evidence | Scope or gap |
| --- | --- | --- | --- |
| R1 | Harmonized activity calendar | `/` monthly calendar and empirical range; `/explore` observed grid and replay | Provisional supplied coverage. Conversion limited to supported Suomi-NPP SP scope. |
| R2 | Compare across MODIS and VIIRS | `/` held-year model table, platform flags and bands; `/methods` | Agreement varies by region, metric and extreme months. |
| R3 | Consistent historical time series | Trend and regime labels at `/` | Sensor/product gaps stay visible. NRT is separate. |
| R4 | Select date and region, then download | Month and region at `/`, specific UTC window at `/explore`, CSV and manifests | Daily observations limited to the separate published observation archive. |
| R5 | Preserve context through sensor transition | `/demo` and `/pitch`, with observation replay linked | Replay is an evaluated scenario. No calendar cutoff is inferred from platform presence. |
| R6 | Explain source and methods | `/methods`, provenance download and observation methodology | Parquet-linked retrieval evidence remains missing. |
| R7 | Help responders and researchers inspect evidence | Research workflow at `/`, NASA FIRMS links and scope on `/pitch` | Operational warning accuracy remains unevaluated. |
