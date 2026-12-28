# Corevista
Full-stack BI &amp; secure purchase-bill management platform built with Java Spring Boot, React, Node.js, and Aiven Cloud MySQL, featuring JWT-based RBAC (Admin, Viewer, Analyst) and email/SMS OTP verification.
Login Portals -
Corevista uses a role-based login gateway that routes each user to a dedicated portal and dashboard based on their assigned permissions:
1. Portal Selector
<img width="1755" height="872" alt="image" src="https://github.com/user-attachments/assets/7246289c-3ada-4753-a446-a02b4bcceadf" />


2. Admin Portal

<img width="886" height="836" alt="image" src="https://github.com/user-attachments/assets/e5e24168-7968-4601-a26d-c0d8b9aed8dc" />

Dedicated sign-in for administrators with full access to dataset management, user management, and uploading/assigning/deleting Purchase Bills.


3. Analyst Portal

<img width="735" height="847" alt="image" src="https://github.com/user-attachments/assets/cdbfa5a3-fc3f-4948-914f-300fad44db10" />

Dedicated sign-in for analysts focused on the Overall Summary, operational analytics, market simulations, and custom reports (restricted from `/api/bills/`).


4. Viewer Portal

<img width="697" height="846" alt="image" src="https://github.com/user-attachments/assets/fb351a13-0b73-4c4c-ac7a-7e0e7441eae5" />

Dedicated read-only sign-in for viewers to preview and download only the Purchase Bills specifically assigned to their account.

Sign up page with OTP verification-

<img width="602" height="791" alt="image" src="https://github.com/user-attachments/assets/b589cf76-6596-4328-80c5-14f65659ca60" />


Dashboard Page-

<img width="1887" height="862" alt="image" src="https://github.com/user-attachments/assets/9061f1d1-445c-42ae-9015-2a7d7d73bbe3" />


Dataset uploads for Data Explore-

<img width="1886" height="842" alt="image" src="https://github.com/user-attachments/assets/57ef0e80-1684-42a8-9a57-ed5dd912bc38" />



Data Explorer-

This workspace enables authorized users (Admin and Analyst) to upload, manage, and inspect operational datasets directly inside Corevista.


<img width="1881" height="862" alt="image" src="https://github.com/user-attachments/assets/2b3fa9e3-37c8-4640-a222-31b92687c13b" />


<img width="1881" height="853" alt="image" src="https://github.com/user-attachments/assets/59a313c3-6a18-42b5-a018-4e4f6fc5ba9d" />


Overall summary with interactive Chatbot-


<img width="1877" height="855" alt="image" src="https://github.com/user-attachments/assets/d719a05b-3fff-4816-ad27-1a10921d7926" />


Analytics studio-


The Analytics Studio provides interactive visualizations, trend analysis, forecasting, and anomaly detection over your active operational dataset.


<img width="1877" height="807" alt="image" src="https://github.com/user-attachments/assets/1b39f009-4a26-4c78-bbfd-5e49e183df41" />


* Interactive Overview & KPIs: Tracks headline operational metrics and gives quick access to dataset-level analytics controls.
<img width="1577" height="832" alt="image" src="https://github.com/user-attachments/assets/eee9b4e5-9601-479d-81f0-58208d1cc11d" />
* Category Breakdown & Distributions: Compares performance across key dimensions such as cities, regions, or grades to spot top contributors and concentrations.
<img width="1567" height="870" alt="image" src="https://github.com/user-attachments/assets/65d5ecf5-6d4e-4ef1-8136-10bd60e51884" />
* Numeric & Time-Series Trends: Visualizes revenue, sales volume, and cost metrics across dates to surface directional shifts and seasonal patterns.
<img width="1611" height="831" alt="image" src="https://github.com/user-attachments/assets/50ab7204-85e4-41d2-bd9a-661dac7dc5bf" />
* Sales Forecasting & Drilldowns: Generates forward-looking revenue projections alongside deeper drilldown analysis for planning.
<img width="1576" height="847" alt="image" src="https://github.com/user-attachments/assets/4ee35bea-bf6b-4c15-8811-3190e8c12ec7" />
* Anomaly Detection & Exceptions: Flags unusual spikes or drops (using median absolute deviation) so teams can quickly investigate outliers.
Exception and Spike alerts-
<img width="1246" height="697" alt="image" src="https://github.com/user-attachments/assets/4d941e86-0408-4eae-805e-53c2d53010f2" />
<img width="1226" height="708" alt="image" src="https://github.com/user-attachments/assets/bf7953d7-5971-428b-8220-52bf512d4d53" />
Compare Snapshots-
<img width="925" height="757" alt="image" src="https://github.com/user-attachments/assets/08af16b1-6c65-46fd-bbde-6f3bd3815093" />
<img width="922" height="532" alt="image" src="https://github.com/user-attachments/assets/5ce0482c-0c64-4030-b503-9516c5a9e6a2" />
Sales Forecast-
<img width="1892" height="552" alt="image" src="https://github.com/user-attachments/assets/57b6a278-83ad-4d1b-bfa4-4785fb38e450" />
<img width="1572" height="701" alt="image" src="https://github.com/user-attachments/assets/18d20131-2706-496d-8662-b62059eb7ce7" />
<img width="1581" height="852" alt="image" src="https://github.com/user-attachments/assets/837fd13d-3d79-488a-b3d4-5d43be7a52c0" />
Warehouse & Driver Details-
<img width="1882" height="852" alt="image" src="https://github.com/user-attachments/assets/77aa4146-63da-4af6-be56-8f529bd5ebe3" />
<img width="1527" height="807" alt="image" src="https://github.com/user-attachments/assets/aab62e70-a556-4942-b934-40e51c8ee020" />
Purchase Bills(Bills Upload by admin)-
<img width="1856" height="845" alt="image" src="https://github.com/user-attachments/assets/f0dad7b2-f929-45ac-abf7-f4b7be3b1611" />
<img width="1557" height="215" alt="image" src="https://github.com/user-attachments/assets/c6c107cc-2ec6-4bc4-960f-c5e234ec9e58" />
Custom Reports-
<img width="1892" height="837" alt="image" src="https://github.com/user-attachments/assets/ffe39352-fe22-4b5b-a568-c91b08051f18" />
profile-
<img width="1587" height="782" alt="image" src="https://github.com/user-attachments/assets/5082e46f-4d4f-48c1-928d-e1c7b6d76060" />
User management by the Admin-
<img width="1351" height="812" alt="image" src="https://github.com/user-attachments/assets/af4d7f2c-b991-404d-ac54-fe361f51e22e" />

Analyst portal-
<img width="1881" height="840" alt="image" src="https://github.com/user-attachments/assets/9521cff0-4d50-4606-be1a-789c37573d3b" />

Viewer's portal-
<img width="1906" height="858" alt="image" src="https://github.com/user-attachments/assets/4bb9502b-2569-4f19-9f41-40ea30d36f75" />
<img width="1556" height="867" alt="image" src="https://github.com/user-attachments/assets/525c70c3-3676-4850-b4fb-2b3b257cdb65" />
<img width="1887" height="792" alt="image" src="https://github.com/user-attachments/assets/3d6d4c96-ec40-490e-b627-70a9ffeaa058" />
    view bill-
    <img width="1470" height="801" alt="image" src="https://github.com/user-attachments/assets/53984ab3-fab0-4c95-bee5-86d70911ca56" />



