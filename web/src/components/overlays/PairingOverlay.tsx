import { useContext } from 'react';
import { BLEContext } from '../../context/BLEContext';
import { DeviceInfo_PairingMode } from '../../services/packetService/toothpacket/toothpacket_pb.js';
import ECDHOverlay from './ECDHOverlay';
import CodePairingOverlay from './CodePairingOverlay';

interface PairingOverlayProps {
    onChangeOverlay: (overlay: string | null) => void;
}

// Show the pairing screen for the mode the connected device reports:
// secure (default) pastes the typed key, unsecured enters a one-time code
const PairingOverlay = ({ onChangeOverlay }: PairingOverlayProps) => {
    const { pairingMode } = useContext(BLEContext)!;
    return pairingMode === DeviceInfo_PairingMode.UNSECURED
        ? <CodePairingOverlay onChangeOverlay={onChangeOverlay} />
        : <ECDHOverlay onChangeOverlay={onChangeOverlay} />;
};

export default PairingOverlay;
